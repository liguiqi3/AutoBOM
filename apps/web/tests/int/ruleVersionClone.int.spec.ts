// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { cloneRulesToVersion, createDraftFromVersions } from '@/modules/rules'

// 规则版本的复制与合并（真实数据库）：规则整批写入新草稿、原样搬运（含别名、启停、优先级、尺寸）、
// 来源重叠时按内容去重、写入中途出错整体回滚。用例自建的版本、规则全部按记下的 ID 清理
describe('规则版本的复制与合并', () => {
  let payload: Payload
  const marker = `int-clone-${Date.now().toString(36)}`
  const versionIds: string[] = []
  const createdRuleIds: string[] = []
  const ruleTables = { 'classification-rules': 'classification_rules', 'package-rules': 'package_rules', 'regex-patterns': 'regex_patterns' } as const
  type Family = keyof typeof ruleTables

  const createSource = async (suffix: string) => {
    const version = await payload.create({
      collection: 'rule-versions',
      data: { versionCode: `${marker}-${suffix}`, status: 'draft', hash: `${marker}-${suffix}` },
      overrideAccess: true,
    })
    versionIds.push(version.id)
    return version
  }
  const addRule = async (family: Family, versionId: string, data: Record<string, unknown>) => {
    const doc = await payload.create({ collection: family, data: { ruleVersion: versionId, ...data }, overrideAccess: true } as never)
    createdRuleIds.push(String(doc.id))
    return doc
  }
  type StoredRule = Record<string, unknown> & { id: string; ruleVersion: unknown; createdAt?: unknown; updatedAt?: unknown }
  const rulesOf = async (family: Family, versionId: string) =>
    (await payload.find({ collection: family, where: { ruleVersion: { equals: versionId } }, limit: 1000, depth: 0, sort: 'name', overrideAccess: true })).docs as unknown as StoredRule[]
  // 搬运后应该一样的部分：除 id、所属版本与时间戳之外的全部字段；别名行只比顺序与值
  const shape = (family: Family, rule: StoredRule) => {
    const { id: _id, ruleVersion: _ruleVersion, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = rule
    if (family === 'package-rules') return { ...rest, aliases: ((rule.aliases as Array<{ value?: string }>) ?? []).map((alias) => alias.value) }
    return JSON.parse(JSON.stringify(rest))
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
  })

  afterAll(async () => {
    // 只按本用例记下的版本 ID 定位：版本里的规则（含复制出来的）与相关的审计行一并清掉，不触碰既有数据
    const pool = getDbPool()
    const ruleIdRows: Array<{ id: string }> = []
    for (const table of Object.values(ruleTables)) {
      ruleIdRows.push(...(await pool.query<{ id: string }>(`SELECT id FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [versionIds])).rows)
    }
    const targets = [...versionIds, ...createdRuleIds, ...ruleIdRows.map((row) => row.id)]
    await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [targets])
    for (const table of Object.values(ruleTables)) {
      await pool.query(`DELETE FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [versionIds])
    }
    await pool.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [versionIds])
  })

  it('复制：三类规则原样搬进新草稿（含别名、启停、优先级、尺寸）', async () => {
    const source = await createSource('copy')
    await addRule('classification-rules', source.id, { name: `${marker} 电阻`, priority: 10, conditions: { keyword: '电阻', all: ['贴片'] }, outputs: { category: '电阻' }, enabled: true })
    await addRule('classification-rules', source.id, { name: `${marker} 电容`, priority: 20.5, conditions: { keyword: '电容' }, outputs: { category: '电容', package: '0603' }, enabled: false })
    await addRule('package-rules', source.id, { normalizedPackage: `${marker}-0603`, aliases: [{ value: `${marker}-0603-2` }, { value: '0603 Metric' }], priority: 5, enabled: true })
    await addRule('package-rules', source.id, { normalizedPackage: `${marker}-0805`, priority: 100, enabled: false })
    await addRule('package-rules', source.id, { normalizedPackage: `${marker}-L`, dimensions: { length: 2.0, unit: 'mm' }, priority: null, enabled: true })
    await addRule('regex-patterns', source.id, { name: `${marker} 阻值`, pattern: '\\d+\\.?\\d*[kK]?[RΩ]?', flags: 'i', targetField: '阻值', extractType: 'regex', priority: 1, enabled: true })
    await addRule('regex-patterns', source.id, { name: `${marker} 容差`, pattern: '±\\d+%', flags: 'g', targetField: '容差', extractType: 'regex', priority: 2, enabled: false })

    const draft = await createDraftFromVersions(payload, { sourceVersionIds: [source.id] })
    versionIds.push(draft.id)
    expect(draft.counts).toEqual({ 'classification-rules': 2, 'package-rules': 3, 'regex-patterns': 2 })
    expect(draft.skippedDuplicates).toBe(0)

    for (const family of Object.keys(ruleTables) as Family[]) {
      const from = await rulesOf(family, source.id)
      const to = await rulesOf(family, draft.id)
      expect(to.map((rule) => shape(family, rule)), family).toEqual(from.map((rule) => shape(family, rule)))
      // 是新的行：id 与来源不同，全部指向新草稿
      expect(new Set(to.map((rule) => rule.id)).size, family).toBe(from.length)
      expect(to.some((rule) => from.some((origin) => origin.id === rule.id)), family).toBe(false)
      expect(to.every((rule) => String(rule.ruleVersion) === draft.id), family).toBe(true)
    }
  })

  it('合并：两个来源里内容相同的规则只留一条，其余全部搬入', async () => {
    const left = await createSource('left')
    const right = await createSource('right')
    const shared = { name: `${marker} 共有`, priority: 100, conditions: { keyword: '共有' }, outputs: { category: '共有' }, enabled: true }
    await addRule('classification-rules', left.id, shared)
    await addRule('classification-rules', right.id, { ...shared })
    await addRule('classification-rules', left.id, { name: `${marker} 左`, priority: 1, conditions: {}, outputs: { category: '左' }, enabled: true })
    await addRule('classification-rules', right.id, { name: `${marker} 右`, priority: 2, conditions: {}, outputs: { category: '右' }, enabled: true })
    await addRule('package-rules', left.id, { normalizedPackage: `${marker}-SOT`, aliases: [{ value: 'SOT23' }], priority: 100, enabled: true })
    await addRule('package-rules', right.id, { normalizedPackage: `${marker}-SOT`, aliases: [{ value: 'SOT23' }], priority: 100, enabled: true })
    await addRule('package-rules', left.id, { normalizedPackage: `${marker}-QFN`, priority: 100, enabled: true })

    const merged = await createDraftFromVersions(payload, { sourceVersionIds: [left.id, right.id] })
    versionIds.push(merged.id)
    expect(merged.counts).toEqual({ 'classification-rules': 3, 'package-rules': 2, 'regex-patterns': 0 })
    expect(merged.skippedDuplicates).toBe(2)
    for (const family of ['classification-rules', 'package-rules'] as Family[]) {
      const names = (await rulesOf(family, merged.id)).map((rule) => rule.name ?? rule.normalizedPackage)
      expect(new Set(names).size, family).toBe(names.length)
    }
  })

  // 包一层连接：记下执行的每条语句，并可以让某张表的插入语句失败（模拟写到一半时断开）
  const withTracedConnection = async (failOnTable: string | null, run: () => Promise<void>) => {
    const pool = getDbPool()
    const statements: string[] = []
    const connect = pool.connect.bind(pool)
    const spy = vi.spyOn(pool, 'connect').mockImplementation((async () => {
      const client = await connect()
      return new Proxy(client, {
        get(target, property) {
          if (property === 'query') {
            return async (sql: string, values?: unknown[]) => {
              statements.push(sql.trim().split(/\s+/).slice(0, 5).join(' '))
              if (failOnTable && sql.includes(`insert into ${failOnTable}`)) throw new Error('模拟：写入中途断开')
              return target.query(sql, values)
            }
          }
          const value = Reflect.get(target, property, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    }) as unknown as typeof pool.connect)
    try {
      await run()
    } finally {
      spy.mockRestore()
    }
    return statements
  }

  it('整批写入：每张表一条插入语句（别名表另算），不是逐条新建', async () => {
    const source = await createSource('bulk')
    for (let index = 0; index < 7; index += 1) {
      await addRule('classification-rules', source.id, { name: `${marker} 批量分类 ${index}`, priority: index, conditions: { keyword: `k${index}` }, outputs: { category: `c${index}` }, enabled: true })
      await addRule('package-rules', source.id, { normalizedPackage: `${marker}-bulk-${index}`, aliases: [{ value: `${marker}-bulk-${index}-a` }], priority: index, enabled: true })
      await addRule('regex-patterns', source.id, { name: `${marker} 批量算子 ${index}`, pattern: `p${index}\\d+`, flags: 'i', targetField: `f${index}`, extractType: 'regex', priority: index, enabled: true })
    }
    const target = await createSource('bulk-target')
    let result: Awaited<ReturnType<typeof cloneRulesToVersion>> | undefined
    const statements = await withTracedConnection(null, async () => {
      result = await cloneRulesToVersion(payload, { sourceVersionIds: [source.id], targetVersionId: target.id })
    })
    expect(result?.counts).toEqual({ 'classification-rules': 7, 'package-rules': 7, 'regex-patterns': 7 })
    expect(statements.filter((statement) => statement.startsWith('insert into classification_rules'))).toHaveLength(1)
    expect(statements.filter((statement) => statement.startsWith('insert into package_rules ('))).toHaveLength(1)
    expect(statements.filter((statement) => statement.startsWith('insert into package_rules_aliases'))).toHaveLength(1)
    expect(statements.filter((statement) => statement.startsWith('insert into regex_patterns'))).toHaveLength(1)
    expect(statements.at(-1)).toBe('commit')
  })

  it('写入中途出错：整个事务回滚，目标版本里一条规则都没有', async () => {
    const source = await createSource('atomic')
    await addRule('classification-rules', source.id, { name: `${marker} 原子分类`, priority: 1, conditions: {}, outputs: { category: 'x' }, enabled: true })
    await addRule('package-rules', source.id, { normalizedPackage: `${marker}-atomic`, priority: 1, enabled: true })
    await addRule('regex-patterns', source.id, { name: `${marker} 原子算子`, pattern: 'a\\d+', flags: 'i', targetField: 'x', extractType: 'regex', priority: 1, enabled: true })
    const target = await createSource('atomic-target')

    // 前两张表已经写进事务，第三张表失败
    const statements = await withTracedConnection('regex_patterns', async () => {
      await expect(cloneRulesToVersion(payload, { sourceVersionIds: [source.id], targetVersionId: target.id })).rejects.toThrow('模拟：写入中途断开')
    })
    expect(statements.at(-1)).toBe('rollback')
    for (const family of Object.keys(ruleTables) as Family[]) expect(await rulesOf(family, target.id), family).toHaveLength(0)
    // 目标版本本身还在，来源版本一条没少
    expect(await payload.findByID({ collection: 'rule-versions', id: target.id, depth: 0, overrideAccess: true })).toMatchObject({ id: target.id })
    expect(await rulesOf('regex-patterns', source.id)).toHaveLength(1)
  })
})
