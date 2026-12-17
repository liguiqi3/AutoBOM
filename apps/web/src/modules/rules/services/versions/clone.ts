import { randomBytes, randomUUID } from 'node:crypto'
import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'
import type { ClassificationRule, PackageRule, RegexPattern } from '@/payload-types'

import type { RuleFamilyCounts } from './stats'

// 把若干来源版本里的规则整批复制到一个草稿版本（「复制为新草稿」与「合并」都用它）。
// 整批写入而不是逐条经 Payload 新建：八百多条规则逐条新建要三十秒上下（每条都要过字段校验、再写一行审计），
// 整批写入是一个事务里的几条语句，一两秒就完；中途任何一条出错整体回滚，不会留下复制了一半的草稿。
// 复制的是库里已有的规则，字段校验在它们入库时已经做过，这里原样搬运；复制本身的追溯靠接口层记的那条
// 「复制/合并草稿」审计（来源、条数），不再给每条规则各记一行。
// 表名与列名是 Payload 的 postgres 适配器建出来的那一套（字段名的蛇形写法），与迁移保持一致
const RULE_TABLES = {
  'classification-rules': 'classification_rules',
  'package-rules': 'package_rules',
  'regex-patterns': 'regex_patterns',
} as const
type RuleFamily = keyof typeof RULE_TABLES

// 一条插入语句带多少行：每行不到十个参数，五百行离 PostgreSQL 单条语句的参数上限（65535）还远
const ROWS_PER_STATEMENT = 500

// 要搬的规则：只要求搬运时用到的字段（从库里读出来的完整文档自然满足）
type ClassificationLike = Pick<ClassificationRule, 'id' | 'name' | 'priority' | 'conditions' | 'outputs' | 'enabled'>
type PackageLike = Pick<PackageRule, 'id' | 'normalizedPackage' | 'aliases' | 'dimensions' | 'priority' | 'enabled'>
type PatternLike = Pick<RegexPattern, 'id' | 'name' | 'pattern' | 'flags' | 'targetField' | 'extractType' | 'priority' | 'enabled'>

export type RulesToClone = {
  classifications: ReadonlyArray<ClassificationLike>
  packages: ReadonlyArray<PackageLike>
  patterns: ReadonlyArray<PatternLike>
}

export type CloneRulesInput = {
  // 按调用方给定的来源顺序
  sourceVersionIds: string[]
  targetVersionId: string
}

export type CloneRulesResult = {
  counts: RuleFamilyCounts
  skippedDuplicates: number
}

// 合并来源重叠时按内容签名去重，同一草稿内不出现重复规则。签名覆盖这类规则的全部业务字段：
// 两条规则签名相同，存下来的行也就相同，保留先出现的（来源顺序靠前的）那条即可
export const pickRulesToClone = (rules: RulesToClone): RulesToClone & { skippedDuplicates: number } => {
  const seen = new Set<string>()
  let skippedDuplicates = 0
  const keep = (signature: string) => {
    if (seen.has(signature)) {
      skippedDuplicates += 1
      return false
    }
    seen.add(signature)
    return true
  }
  return {
    classifications: rules.classifications.filter((rule) => keep(JSON.stringify([rule.name, rule.priority, rule.conditions, rule.outputs, rule.enabled]))),
    packages: rules.packages.filter((rule) =>
      keep(JSON.stringify([rule.normalizedPackage, rule.aliases?.map((alias) => alias.value), rule.dimensions, rule.priority, rule.enabled])),
    ),
    patterns: rules.patterns.filter((rule) =>
      keep(JSON.stringify([rule.name, rule.pattern, rule.flags, rule.targetField, rule.extractType, rule.priority, rule.enabled])),
    ),
    skippedDuplicates,
  }
}

// 读取某版本某规则族的全部规则（分页取完）
const loadRules = async <T>(payload: Payload, collection: RuleFamily, versionId: string): Promise<T[]> => {
  const rows: T[] = []
  let page = 1
  for (;;) {
    const result = await payload.find({ collection, where: { ruleVersion: { equals: versionId } }, limit: 500, page, depth: 0, overrideAccess: true })
    rows.push(...(result.docs as T[]))
    if (!result.hasNextPage) return rows
    page += 1
  }
}

const loadSources = async (payload: Payload, versionIds: string[]): Promise<RulesToClone> => {
  const classifications: ClassificationLike[] = []
  const packages: PackageLike[] = []
  const patterns: PatternLike[] = []
  for (const versionId of versionIds) {
    classifications.push(...(await loadRules<ClassificationLike>(payload, 'classification-rules', versionId)))
    packages.push(...(await loadRules<PackageLike>(payload, 'package-rules', versionId)))
    patterns.push(...(await loadRules<PatternLike>(payload, 'regex-patterns', versionId)))
  }
  return { classifications, packages, patterns }
}

type SqlClient = {
  query: (sql: string, values?: unknown[]) => Promise<unknown>
}

const chunksOf = <T>(rows: ReadonlyArray<T>): T[][] => {
  const chunks: T[][] = []
  for (let index = 0; index < rows.length; index += ROWS_PER_STATEMENT) chunks.push(rows.slice(index, index + ROWS_PER_STATEMENT))
  return chunks
}

// 一条多行插入语句：每行的值依次展开成一个参数数组；casts 给每一列显式的类型（uuid、jsonb…）
const insertRows = async (client: SqlClient, table: string, columns: readonly string[], casts: readonly string[], rows: ReadonlyArray<readonly unknown[]>) => {
  for (const chunk of chunksOf(rows)) {
    const values: unknown[] = []
    const tuples = chunk.map((row) => {
      const base = values.length
      values.push(...row)
      return `(${row.map((_, column) => `$${base + column + 1}::${casts[column]}`).join(', ')})`
    })
    await client.query(`insert into ${table} (${columns.join(', ')}) values ${tuples.join(', ')}`, values)
  }
}

// 规则行 id 由这边生成：封装规则的别名行要指回自己的规则；别名行自己的 id 沿用 Payload 给数组行生成的那种 24 位十六进制
const rowId = () => randomUUID()
const aliasRowId = () => randomBytes(12).toString('hex')

const writeRules = async (client: SqlClient, rules: RulesToClone, targetVersionId: string) => {
  await insertRows(
    client,
    RULE_TABLES['classification-rules'],
    ['id', 'name', 'priority', 'conditions', 'outputs', 'enabled', 'rule_version_id'],
    ['uuid', 'text', 'numeric', 'jsonb', 'jsonb', 'boolean', 'uuid'],
    rules.classifications.map((rule) => [rowId(), rule.name, rule.priority ?? null, JSON.stringify(rule.conditions), JSON.stringify(rule.outputs), rule.enabled ?? true, targetVersionId]),
  )

  const packageIds = new Map<PackageLike, string>()
  await insertRows(
    client,
    RULE_TABLES['package-rules'],
    ['id', 'normalized_package', 'dimensions', 'priority', 'enabled', 'rule_version_id'],
    ['uuid', 'text', 'jsonb', 'numeric', 'boolean', 'uuid'],
    rules.packages.map((rule) => {
      const id = rowId()
      packageIds.set(rule, id)
      return [id, rule.normalizedPackage, rule.dimensions === null || rule.dimensions === undefined ? null : JSON.stringify(rule.dimensions), rule.priority ?? null, rule.enabled ?? true, targetVersionId]
    }),
  )
  const aliasRows: unknown[][] = []
  for (const rule of rules.packages) {
    const parentId = packageIds.get(rule)
    const aliases = rule.aliases ?? []
    for (let order = 0; order < aliases.length; order += 1) aliasRows.push([aliasRowId(), order, parentId, aliases[order].value])
  }
  await insertRows(client, 'package_rules_aliases', ['id', '_order', '_parent_id', 'value'], ['text', 'int', 'uuid', 'text'], aliasRows)

  await insertRows(
    client,
    RULE_TABLES['regex-patterns'],
    ['id', 'name', 'pattern', 'flags', 'target_field', 'extract_type', 'priority', 'enabled', 'rule_version_id'],
    ['uuid', 'text', 'text', 'text', 'text', 'text', 'numeric', 'boolean', 'uuid'],
    rules.patterns.map((rule) => [rowId(), rule.name, rule.pattern, rule.flags ?? null, rule.targetField, rule.extractType, rule.priority ?? null, rule.enabled ?? true, targetVersionId]),
  )
}

export const cloneRulesToVersion = async (payload: Payload, input: CloneRulesInput): Promise<CloneRulesResult> => {
  const picked = pickRulesToClone(await loadSources(payload, input.sourceVersionIds))
  const client = await getDbPool().connect()
  try {
    await client.query('begin')
    await client.query("set local statement_timeout = '60s'")
    await writeRules(client, picked, input.targetVersionId)
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
  return {
    counts: {
      'classification-rules': picked.classifications.length,
      'package-rules': picked.packages.length,
      'regex-patterns': picked.patterns.length,
    },
    skippedDuplicates: picked.skippedDuplicates,
  }
}
