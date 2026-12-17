import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import { readFile, stat } from 'fs/promises'
import path from 'path'

import type { Job } from 'bullmq'
import type { Payload, Where } from 'payload'

import { BUILT_IN_ROLES, ensureBuiltInRoles } from '@/modules/identity'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import type { AdminImportJobData } from '../imports/rules'
import { putObject } from '@/lib/storage/objectStorage'
import type { ImportJob, RuleVersion } from '@/payload-types'
import { assembleLegacyRuleBundle, legacyRuleBundleIdentity, verifyLegacyRuleBundle } from './legacyRuleBundle'

export type LegacyCategory = 'customers' | 'rules' | 'materials' | 'truth'

type SourceDefinition = {
  id: string
  category: LegacyCategory
  relativePath: string
}

export type LegacyPlanItem = SourceDefinition & {
  file: string
  sha256: string
  size: number
  customers?: string[]
}

export type LegacyResult = {
  id: string
  outcome: 'created' | 'skipped'
  detail: string
}

const sources: SourceDefinition[] = [
  { id: 'customers', category: 'customers', relativePath: 'json/Client_Name_Lib.json' },
  { id: 'base-class', category: 'rules', relativePath: 'json/base_class.json' },
  { id: 'classification-keys', category: 'rules', relativePath: 'json/Configurable_Classify_Key_Parameter_Lib.json' },
  { id: 'classification-names', category: 'rules', relativePath: 'json/Configurable_Classify_Name_Lib.json' },
  { id: 'gear-mapping', category: 'rules', relativePath: 'json/Local_Parameters_Standardize_Gear_Mapping_Lib.json' },
  { id: 'packages', category: 'rules', relativePath: 'json/Package_All_Lib.json' },
  { id: 'regex-patterns', category: 'rules', relativePath: 'json/base_patterns.json' },
  { id: 'materials', category: 'materials', relativePath: '1_Material_Lib_performance_parameter_standlization.xlsx' },
  { id: 'truth', category: 'truth', relativePath: 'BOM Truth Tabulate Lib.xlsx' },
]

export const parseLegacyCustomers = (content: string): string[] => {
  const parsed: unknown = JSON.parse(content)
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    throw new Error('客户列表必须是字符串数组。')
  }
  return [...new Set(parsed.map((name) => name.trim()).filter((name) => name && !['--选择客户--', '新增客户'].includes(name)))]
}

export const legacyCustomerCode = (name: string): string => {
  const ascii = name.trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase()
  if (ascii && /^[\x00-\x7F]+$/.test(name)) return ascii
  return `LEGACY_${createHash('sha256').update(name).digest('hex').slice(0, 12).toUpperCase()}`
}

const hashFile = async (file: string) => {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export const buildLegacyPlan = async (root: string, categories: LegacyCategory[] = ['customers', 'rules', 'materials', 'truth']) => {
  const selected = sources.filter((source) => categories.includes(source.category))
  const plan: LegacyPlanItem[] = []
  for (const source of selected) {
    const file = path.join(root, source.relativePath)
    let size: number
    try {
      size = (await stat(file)).size
    } catch {
      throw new Error(`缺少旧系统源文件：${file}`)
    }
    if (size === 0) throw new Error(`旧系统源文件为空：${file}`)

    let customers: string[] | undefined
    if (source.category === 'customers') {
      customers = parseLegacyCustomers(await readFile(file, 'utf8'))
      if (customers.length === 0) throw new Error('旧客户列表没有可迁移的客户。')
    } else if (source.category === 'rules') {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`规则文件不是 JSON 对象：${file}`)
      }
    }

    plan.push({ ...source, file, size, sha256: await hashFile(file), customers })
  }
  return plan
}

const findOne = async (payload: Payload, collection: 'customers' | 'roles' | 'rule-versions' | 'import-jobs', where: Where) => {
  const result = await payload.find({ collection, where, limit: 1, overrideAccess: true })
  return result.docs[0]
}

const migrateCustomersAndRoles = async (payload: Payload, names: string[]) => {
  let customersCreated = 0
  for (const name of names) {
    if (await findOne(payload, 'customers', { name: { equals: name } })) continue
    const code = legacyCustomerCode(name)
    const collision = await findOne(payload, 'customers', { code: { equals: code } })
    if (collision) throw new Error(`客户编码 ${code} 已被其他客户占用，未迁移：${name}`)
    await payload.create({ collection: 'customers', data: { name, code, status: 'active' }, overrideAccess: true })
    customersCreated += 1
  }
  // 内置的四个角色是预置数据：只补缺失的
  const rolesCreated = await ensureBuiltInRoles(payload)
  return { customersCreated, rolesCreated }
}

const jobTypeFor = (category: Exclude<LegacyCategory, 'customers'>) =>
  ({ rules: 'rule_import', materials: 'material_import', truth: 'truth_import' })[category] as
    'rule_import' | 'material_import' | 'truth_import'

const versionCodeFor = (item: LegacyPlanItem) => `legacy-${path.basename(item.file)}-${item.sha256.slice(0, 8)}`

const relationId = (value: unknown) =>
  value && typeof value === 'object' && 'id' in value ? String(value.id) : String(value ?? '')

const completedJobFor = async (payload: Payload, item: LegacyPlanItem): Promise<ImportJob | undefined> =>
  await findOne(payload, 'import-jobs', {
    and: [
      { jobType: { equals: jobTypeFor(item.category as Exclude<LegacyCategory, 'customers'>) } },
      { sourceHash: { equals: item.sha256 } },
      { status: { equals: 'completed' } },
    ],
  }) as ImportJob | undefined

const applyFile = async (payload: Payload, item: LegacyPlanItem): Promise<LegacyResult> => {
  if (item.category === 'customers') throw new Error('客户数据应由客户迁移步骤处理。')
  if (await completedJobFor(payload, item)) return { id: item.id, outcome: 'skipped', detail: '相同 SHA-256 的导入任务已完成' }

  if (item.category === 'rules') {
    const versionCode = versionCodeFor(item)
    const existing = await findOne(payload, 'rule-versions', { versionCode: { equals: versionCode } }) as RuleVersion | undefined
    if (existing) {
      if (existing.hash !== item.sha256) throw new Error(`规则版本号冲突：${versionCode}`)
      throw new Error(`规则版本 ${versionCode} 已存在但缺少同源完成任务，请先核对来源；不会覆盖已有版本。`)
    }
  } else {
    // 首次迁移只写空主库；已有业务数据须由人工确认来源，避免真值删除或物料 upsert 覆盖。
    const target = item.category === 'materials' ? 'materials' : 'truth-records'
    const existing = await payload.find({ collection: target, limit: 1, overrideAccess: true })
    if (existing.totalDocs > 0) throw new Error(`${target} 已有数据且未发现相同文件的完成任务，请先核对来源。`)
  }

  const buffer = await readFile(item.file)
  if (createHash('sha256').update(buffer).digest('hex') !== item.sha256) {
    throw new Error(`源文件在规划后发生变化：${item.file}`)
  }
  const sourceType = item.category
  const mimeType = item.category === 'rules' ? 'application/json' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const stored = await putObject({ type: sourceType, originalFilename: path.basename(item.file), buffer, contentType: mimeType })
  const storedFile = await ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    originalFilename: path.basename(item.file),
    mimeType,
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    sourceType,
  })
  const importJob = await payload.create({
    collection: 'import-jobs',
    data: {
      jobType: jobTypeFor(item.category as Exclude<LegacyCategory, 'customers'>),
      sourceFile: storedFile.id,
      sourceHash: item.sha256,
      status: 'queued',
      retryCount: 0,
    },
    overrideAccess: true,
  })
  const job = { data: { importJobId: importJob.id, storedFileId: storedFile.id }, attemptsMade: 0 } as Job<AdminImportJobData>
  if (item.category === 'rules') {
    const { processRuleImport } = await import('@/modules/conversion/services/imports/rules')
    await processRuleImport(job)
  } else if (item.category === 'materials') {
    const { processMaterialImport } = await import('@/modules/conversion/services/imports/materials')
    await processMaterialImport(job)
  } else {
    const { processTruthImport } = await import('@/modules/conversion/services/imports/truth')
    await processTruthImport(job)
  }
  return { id: item.id, outcome: 'created', detail: `导入任务 ${importJob.id} 已完成` }
}

export const applyLegacyPlan = async (payload: Payload, plan: LegacyPlanItem[], onProgress: (result: LegacyResult) => void = () => undefined) => {
  const results: LegacyResult[] = []
  for (const item of plan) {
    const result = item.category === 'customers'
      ? await migrateCustomersAndRoles(payload, item.customers ?? []).then(({ customersCreated, rolesCreated }) => ({
          id: item.id,
          outcome: customersCreated + rolesCreated > 0 ? 'created' as const : 'skipped' as const,
          detail: `新增客户 ${customersCreated}、角色 ${rolesCreated}`,
        }))
      : await applyFile(payload, item)
    results.push(result)
    onProgress(result)
  }
  const bundle = await assembleLegacyRuleBundle(payload, plan)
  if (bundle) {
    results.push(bundle)
    onProgress(bundle)
  }
  return results
}

export const verifyLegacyPlan = async (payload: Payload, plan: LegacyPlanItem[]) => {
  const problems: string[] = []
  for (const item of plan) {
    if (item.category === 'customers') {
      for (const name of item.customers ?? []) {
        if (!await findOne(payload, 'customers', { name: { equals: name } })) problems.push(`缺少客户：${name}`)
      }
      for (const role of BUILT_IN_ROLES) {
        if (!await findOne(payload, 'roles', { code: { equals: role.code } })) problems.push(`缺少系统角色：${role.code}`)
      }
      continue
    }
    if (item.category === 'rules') {
      const job = await completedJobFor(payload, item)
      if (!job?.sourceFile) problems.push(`规则来源文件或完成任务缺失：${item.id}`)
      const version = await findOne(payload, 'rule-versions', { versionCode: { equals: versionCodeFor(item) } }) as RuleVersion | undefined
      if (!version || version.hash !== item.sha256) {
        problems.push(`规则版本缺失或 Hash 不符：${item.id}`)
        continue
      }
      if (job && relationId(version.sourceImportJob) !== String(job.id)) problems.push(`规则版本未关联同源导入任务：${item.id}`)
      const collection = item.id === 'regex-patterns' ? 'regex-patterns' : item.id === 'packages' ? 'package-rules' : 'classification-rules'
      const records = await payload.find({ collection, where: { ruleVersion: { equals: version.id } }, limit: 0, overrideAccess: true })
      if (records.totalDocs === 0) problems.push(`规则版本没有正式规则：${item.id}`)
      if (job) {
        const staged = await payload.find({ collection: 'staging-rule-records', where: { importJob: { equals: job.id } }, limit: 0, overrideAccess: true })
        if (staged.totalDocs === 0) problems.push(`规则导入没有暂存记录：${item.id}`)
      }
      continue
    }
    const job = await completedJobFor(payload, item)
    if (!job?.sourceFile) {
      problems.push(`缺少完成的导入任务：${item.id}`)
      continue
    }
    const collection = item.category === 'materials' ? 'materials' : 'truth-records'
    const records = await payload.find({ collection, where: { sourceImportJob: { equals: job.id } }, limit: 0, overrideAccess: true })
    if (records.totalDocs === 0) problems.push(`导入任务没有正式数据：${item.id}`)
    const stagingCollection = item.category === 'materials' ? 'staging-material-records' : 'staging-truth-records'
    const staged = await payload.find({ collection: stagingCollection, where: { importJob: { equals: job.id } }, limit: 0, overrideAccess: true })
    if (staged.totalDocs === 0) problems.push(`${item.id} 导入没有暂存记录`)
  }
  if (legacyRuleBundleIdentity(plan)) {
    const bundle = await verifyLegacyRuleBundle(payload, plan)
    problems.push(...bundle.problems)
  }
  return { ok: problems.length === 0, problems }
}
