import { createHash } from 'crypto'

import {
  AB_MATERIAL_CODE_SEQUENTIAL_BASE,
  AB_MATERIAL_CODE_SEQUENTIAL_PATTERN,
  abMaterialCodeOf,
  isAbMaterialCode,
  packageKeyOf,
  sequentialAbMaterialCode,
} from '@autobom/core'
import { cellValueToPrimitive, normalizeHeader } from '@autobom/importers/shared'
import ExcelJS from 'exceljs'
import type { Job } from 'bullmq'
import { Client } from 'pg'

import { getPayloadClient } from '@/lib/payload'
import { markImportCompleted, markImportFailed, markImportRunning, materializeStoredFile } from './shared'
import type { AdminImportJobData } from './rules'

// 物料库快速导入核心（自 import-materials-fast.ts 抽取，CLI 与 Worker 共用）
// 直接 PG 批量 upsert：73,780 行实测 ~1 分钟，Payload API 逐行写入不可行
//
// 物料编码用 AB 编号（清单第 194 节，规则在 @autobom/core）：工作簿原文是纯数字或已是 AB 编号时按规则换出，
// 原编号写进 materials.legacy_code；规则给不出（带字母或符号）的行在事务内按顺序号分配（AB9 开头，
// 起点取库里已有的最大顺序号，两次导入不会撞号）。写入前核对 material_code 的唯一性：库里已有行的原编号
// 与本行不是同一只物料、或同一文件里两条原编号换出同一个 AB 编号时，行进暂存并写明原因，不悄悄覆盖——
// 恰好 11 位、以 9 开头的纯数字原编号换出的 AB 编号与顺序号区间重合，这一核对是发现它的唯一关口。

export type MaterialRecord = {
  materialCode: string
  // 工作簿「物料编号」一列的原文（去首尾空白）：写库前由它换出 materialCode；写入 legacy_code 的值见
  // upsertMaterialsWithParams（原文本身就是 AB 编号时不覆盖库里已有的原编号）
  legacyCode: string
  normalizedName: string
  category?: string
  manufacturer?: string
  manufacturerPN?: string
  defaultPackage?: string
  lifecycleStatus: 'active' | 'trial' | 'eol' | 'unknown'
  parameters: {
    category?: string
    package?: string
    capacitance?: string
    resistance?: string
    tolerance?: string
    voltage?: string
    power?: string
    inductance?: string
    temperature?: string
    extraParameters: Record<string, unknown>
  }
}

export type MaterialStagingRecord = {
  rowNo: number
  rawPayload: Record<string, unknown>
  normalizedPayload: Record<string, unknown> | null
  validationStatus: 'valid' | 'invalid' | 'skipped'
  validationErrors: Array<{ field: string; message: string }>
  dedupeKey?: string
}

export const chunk = <T>(items: T[], size: number) => {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

const text = (value: unknown): string | undefined => {
  const normalized = String(value ?? '').trim()
  return normalized ? normalized : undefined
}

const statusFromLifecycle = (value: unknown): MaterialRecord['lifecycleStatus'] => {
  const lifecycle = String(value ?? '')
  if (/批量|AP/i.test(lifecycle)) return 'active'
  if (/试产|测试|研发|CA|NA|YF/i.test(lifecycle)) return 'trial'
  if (/停产|失效|99|04|03|02/i.test(lifecycle)) return 'eol'
  return 'unknown'
}

const first = (raw: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = text(raw[key])
    if (value) return value
  }
  return undefined
}

export const readMaterialSource = async (file: string): Promise<{ records: MaterialRecord[]; staging: MaterialStagingRecord[] }> => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(file)
  const worksheet = workbook.worksheets[0]
  if (!worksheet) return { records: [], staging: [] }

  const headers = (worksheet.getRow(1).values as unknown[]).map((value) => normalizeHeader(cellValueToPrimitive(value)))
  const byCode = new Map<string, MaterialRecord>()
  const staging: MaterialStagingRecord[] = []

  worksheet.eachRow((row, rowNo) => {
    if (rowNo === 1) return

    const raw: Record<string, unknown> = {}
    row.eachCell({ includeEmpty: false }, (cell, colNo) => {
      const header = headers[colNo]
      if (!header) return
      raw[header] = cellValueToPrimitive(cell.value)
    })

    // 工作簿「物料编号 / 物料编码 / MaterialCode」一列的原文：文件内重复判断与去重键都按它，
    // materialCode 换成 AB 编号（规则给不出的留空，写库前在事务内分配顺序号，见 assignMaterialCodes）
    const sourceMaterialCode = first(raw, ['物料编号', '物料编码', 'MaterialCode'])
    const normalizedName = first(raw, ['物料名称(第二页)', '物料名称', '标准名称', 'MaterialName'])
    if (!sourceMaterialCode || !normalizedName) {
      staging.push({
        rowNo,
        rawPayload: raw,
        normalizedPayload: { materialCode: sourceMaterialCode ?? '', legacyCode: sourceMaterialCode, normalizedName },
        validationStatus: 'invalid',
        validationErrors: [
          ...(!sourceMaterialCode ? [{ field: '物料编号', message: '物料编号为空' }] : []),
          ...(!normalizedName ? [{ field: '物料名称(第二页)', message: '物料名称为空' }] : []),
        ],
        dedupeKey: sourceMaterialCode,
      })
      return
    }
    if (byCode.has(sourceMaterialCode)) {
      staging.push({
        rowNo,
        rawPayload: raw,
        normalizedPayload: { materialCode: sourceMaterialCode, normalizedName },
        validationStatus: 'skipped',
        validationErrors: [{ field: '物料编号', message: '同一文件内物料编号重复' }],
        dedupeKey: sourceMaterialCode,
      })
      return
    }

    const category = first(raw, ['物料组(第三页)', '类别粗细粒度信息检索列', '类别识别结果', '类别', 'Category'])
    const packageValue =
      first(raw, ['封装描述(第二页)', '电阻封装标准化', '电容封装标准化', '分立式封装标准化', '电感封装标准化']) ??
      first(raw, ['封装', '客户封装', 'Package'])
    const tolerance = first(raw, ['电阻公差标准化', '电容公差标准化', '电感公差标准化'])

    const record: MaterialRecord = {
      materialCode: (abMaterialCodeOf(sourceMaterialCode) ?? ''),
      legacyCode: sourceMaterialCode,
      normalizedName,
      category,
      manufacturer: first(raw, ['制造厂名称(第二页)', '制造厂名称', 'Manufacturer']),
      manufacturerPN: first(raw, ['制造商零件编号', '厂商PN列', '制造商PN', 'MPN']),
      defaultPackage: packageValue,
      lifecycleStatus: statusFromLifecycle(raw['生命周期阶段']),
      parameters: {
        category,
        package: packageValue,
        capacitance: first(raw, ['电容容量标准化']),
        resistance: first(raw, ['电阻阻值标准化']),
        tolerance,
        voltage: first(raw, ['电容电压标准化', '分立式电压标准化']),
        power: first(raw, ['电阻功率标准化']),
        inductance: first(raw, ['电感量标准化']),
        temperature: first(raw, ['电容温度特性标准化', '电容工作温度标准化']),
        extraParameters: raw,
      },
    }
    byCode.set(sourceMaterialCode, record)
    const { extraParameters: _rawParameters, ...normalizedParameters } = record.parameters
    staging.push({
      rowNo,
      rawPayload: raw,
      normalizedPayload: { ...record, parameters: normalizedParameters },
      validationStatus: 'valid',
      validationErrors: [],
      dedupeKey: sourceMaterialCode,
    })
  })

  return { records: [...byCode.values()], staging }
}

export const readMaterialRecords = async (file: string): Promise<MaterialRecord[]> => (await readMaterialSource(file)).records

// 物料库导入的会话级咨询锁（整份导入按 material_code upsert，「查库有没有 → 写入」必须串行，两个导入同时跑会
// 各自看到旧库、各写各的——顺序号的起点与唯一性核对都要对着最新的库做）。Worker 与命令行两个入口都走下面两个函数，
// 同一把锁。写法与 lib/db/advisoryLock 一致：数据库的咨询锁只收整数，键先 hashtext——直接把文字当参数传进去，
// 执行时才报「invalid input syntax for type bigint」（2026-12-19 迁移演练里重跑 seed:demo 时撞到过，单测的替身看不出来）
export const MATERIAL_IMPORT_LOCK_CLASS_ID = 1094864721
export const MATERIAL_IMPORT_LOCK = 'material-import'

export const lockMaterialImport = (client: Pick<Client, 'query'>) =>
  client.query('SELECT pg_advisory_lock($1::int, hashtext($2::text))', [MATERIAL_IMPORT_LOCK_CLASS_ID, MATERIAL_IMPORT_LOCK])

export const unlockMaterialImport = (client: Pick<Client, 'query'>) =>
  client.query('SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [MATERIAL_IMPORT_LOCK_CLASS_ID, MATERIAL_IMPORT_LOCK]).catch(
    () => undefined,
  )

// 原编号的归一形态：AB 编号与它的原编号视为同一个（重复导入「先原编号、后 AB 编号写法」的同一只物料不算撞号）
const legacyKeyOf = (legacy: string | null | undefined) => {
  const trimmed = (legacy ?? '').trim()
  return (trimmed && abMaterialCodeOf(trimmed)) || trimmed || ''
}

// 顺序号与撞号核对（在调用方事务内、写入前调用）：
//   1. 规则没换出 AB 编号的行按顺序号分配，起点取库里已有的最大 AB9 编号（两次导入不撞号）
//   2. 文件内核对：两条不同的原编号换出同一个 AB 编号（只差前导零、或顺序号撞上规则换出的编号）时，
//      后出现的行打回暂存并写明原因
//   3. 库内核对：库里已有行的原编号与本行不是同一只物料时，本行打回暂存——
//      恰好 11 位、以 9 开头的纯数字原编号与顺序号区间重合，唯一性在这里兜底，不悄悄覆盖
// 返回可以写入的物料清单；被剔除行的原因已经写进 staging 对应行。
// records 与 staging 的 valid 行按文件序一一对应（readMaterialSource 同序生成），按序号配对
export const assignMaterialCodes = async (
  client: Pick<Client, 'query'>,
  records: MaterialRecord[],
  staging: MaterialStagingRecord[],
): Promise<MaterialRecord[]> => {
  const validStaging = staging.filter((row) => row.validationStatus === 'valid')
  const stagingOfRecord = new Map<MaterialRecord, MaterialStagingRecord>()
  records.forEach((record, index) => stagingOfRecord.set(record, validStaging[index]))
  const reject = (record: MaterialRecord, message: string) => {
    const row = stagingOfRecord.get(record)
    if (row) {
      row.validationStatus = 'invalid'
      row.validationErrors = [...row.validationErrors, { field: '物料编号', message }]
    }
  }

  // 顺序号分配：AB + (基准 + n)。规则换不出编号的行，先按原编号（legacy_code）认领库里已有的顺序号——
  // 重复导入同一份文件时同一只物料分到同一个编号，不产生新行；库里没有的原编号才分新号，
  // 起点取库里已有的最大 AB9 编号的下一个（两次导入不撞号）
  const pending = records.filter((record) => !record.materialCode)
  if (pending.length > 0) {
    const claimedByLegacy = new Map<string, string>()
    for (let offset = 0; offset < pending.length; offset += 5000) {
      const legacies = pending.slice(offset, offset + 5000).map((record) => record.legacyCode)
      const found = await client.query<{ material_code: string; legacy_code: string | null }>(
        `select material_code, legacy_code from materials where legacy_code in (${legacies.map((_, index) => `$${index + 1}`).join(',')})`,
        legacies,
      )
      for (const row of found.rows) if (row.legacy_code) claimedByLegacy.set(row.legacy_code, row.material_code)
    }
    const unclaimed = pending.filter((record) => !claimedByLegacy.has(record.legacyCode))
    let next = 0
    if (unclaimed.length > 0) {
      // 筛顺序号用的正则取自核心包的形状常量（PostgreSQL 的正则认同一段写法），不在这里另写一份
      const maxRow = await client.query<{ max_code: string | null }>(
        `select max(material_code) as max_code from materials where material_code ~ '${AB_MATERIAL_CODE_SEQUENTIAL_PATTERN.source}'`,
      )
      const maxValue = maxRow.rows[0]?.max_code ? Number.parseInt(maxRow.rows[0].max_code.slice(2), 10) : null
      next = (maxValue ?? AB_MATERIAL_CODE_SEQUENTIAL_BASE - 1) - AB_MATERIAL_CODE_SEQUENTIAL_BASE + 1
    }
    for (const record of pending) {
      record.materialCode = claimedByLegacy.get(record.legacyCode) ?? sequentialAbMaterialCode(next++)
      // 暂存的归一化载荷与记录同源快照，编号定下来后同步
      const row = stagingOfRecord.get(record)
      if (row?.normalizedPayload) row.normalizedPayload = { ...row.normalizedPayload, materialCode: record.materialCode }
    }
  }

  // 文件内核对：同一条 AB 编号只能落到一行上
  const byAbCode = new Map<string, MaterialRecord>()
  const fileUnique: MaterialRecord[] = []
  for (const record of records) {
    const firstRecord = byAbCode.get(record.materialCode)
    if (firstRecord) {
      const firstRow = stagingOfRecord.get(firstRecord)
      reject(
        record,
        `物料编号 ${record.legacyCode} 换算后的物料编码 ${record.materialCode} 与第 ${firstRow?.rowNo ?? '?'} 行的物料编号 ${firstRecord.legacyCode} 换算结果相同，同一物料编码只能是一只物料：请核对这两个编号`,
      )
      continue
    }
    byAbCode.set(record.materialCode, record)
    fileUnique.push(record)
  }

  // 库内核对：库里已有的 material_code 若属于另一只物料（原编号不同），本行不能顶掉它
  const codes = [...byAbCode.keys()]
  const legacyInDb = new Map<string, string | null>()
  for (let offset = 0; offset < codes.length; offset += 5000) {
    const batch = codes.slice(offset, offset + 5000)
    const found = await client.query<{ material_code: string; legacy_code: string | null }>(
      `select material_code, legacy_code from materials where material_code = any($1::text[])`,
      [batch],
    )
    for (const row of found.rows) legacyInDb.set(row.material_code, row.legacy_code)
  }
  const writable: MaterialRecord[] = []
  for (const record of fileUnique) {
    if (!legacyInDb.has(record.materialCode)) {
      writable.push(record)
      continue
    }
    const dbLegacy = legacyInDb.get(record.materialCode) ?? null
    // 同一只物料的判定：库里记了原编号的，两边原编号归一后一致；库里没记（原文本身就是 AB 编号的行、
    // 或手工建的 AB 物料）的，本行原文也得是 AB 编号写法才认成同一只——纯数字原文归一成同一个 AB 编号时
    // 无法区分「同一只」与「恰好 11 位、以 9 开头的原编号撞上顺序号」，保守按撞号处理，进暂存写明原因
    const sameMaterial = dbLegacy
      ? legacyKeyOf(dbLegacy) === legacyKeyOf(record.legacyCode)
      : /^ab/i.test(record.legacyCode.trim()) && legacyKeyOf(record.legacyCode) === record.materialCode
    if (sameMaterial) {
      // 幂等更新
      writable.push(record)
      continue
    }
    reject(
      record,
      `物料编号 ${record.legacyCode} 换算后的物料编码 ${record.materialCode} 在物料库里已经有了（原编号 ${dbLegacy ?? '未记录'}），与本行不是同一只物料：不能覆盖，请核对该编码的归属`,
    )
  }
  return writable
}

export const insertMaterialStagingRows = async (
  client: Client,
  staging: MaterialStagingRecord[],
  importJobId: string,
  sourceFileId?: string,
) => {
  for (const group of chunk(staging, 300)) {
    const values: unknown[] = []
    const placeholders = group.map((record) => {
      const base = values.length
      values.push(
        importJobId,
        sourceFileId ?? null,
        record.rowNo,
        JSON.stringify(record.rawPayload),
        JSON.stringify(record.normalizedPayload),
        record.validationStatus,
        JSON.stringify(record.validationErrors),
        record.dedupeKey ?? null,
      )
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}::jsonb, $${base + 5}::jsonb, $${base + 6}::enum_staging_material_records_validation_status, $${base + 7}::jsonb, $${base + 8}, now(), now())`
    })
    await client.query(
      `insert into staging_material_records (
        import_job_id, source_file_id, row_no, raw_payload, normalized_payload,
        validation_status, validation_errors, dedupe_key, created_at, updated_at
      ) values ${placeholders.join(',')}`,
      values,
    )
  }
}

export const insertImportJobRow = async (client: Client, sourceHash: string) => {
  const result = await client.query<{ id: string }>(
    `insert into import_jobs (job_type, source_hash, status, retry_count, rollbackable, created_at, updated_at)
     values ('material_import', $1, 'running', 0, true, now(), now())
     returning id`,
    [sourceHash],
  )
  return result.rows[0].id
}

// 在调用方事务内批量 upsert 物料 + 重建参数；库序从 1 起（导入行序，决胜键）
// legacy_code 写工作簿原文（原编号）；原文本身就是 AB 编号时写 null，coalesce 保住库里已有的原编号不被覆盖
// （撞号行在 assignMaterialCodes 里已经剔除，走到这里的 on conflict 都是同一只物料的幂等更新）
export const upsertMaterialsWithParams = async (client: Client, records: MaterialRecord[], importJobId: string) => {
  const materialIds = new Map<string, string>()
  for (const group of chunk(records, 800)) {
    const values: unknown[] = []
    const placeholders = group.map((record, index) => {
      const base = values.length
      values.push(
        record.materialCode,
        isAbMaterialCode(record.legacyCode.toUpperCase()) ? null : record.legacyCode,
        record.normalizedName,
        record.category,
        record.manufacturer,
        record.manufacturerPN,
        record.defaultPackage,
        record.lifecycleStatus,
        importJobId,
        true,
        // 库序全局递增（跨批次不重置）：已完成数量 + 批内序号
        materialIds.size + index + 1,
      )
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}::enum_materials_lifecycle_status, $${base + 9}, $${base + 10}, $${base + 11}, now(), now())`
    })

    const result = await client.query<{ id: string; material_code: string }>(
      `insert into materials (
        material_code, legacy_code, normalized_name, category, manufacturer, manufacturer_p_n, default_package,
        lifecycle_status, source_import_job_id, is_active, library_order, created_at, updated_at
      )
      values ${placeholders.join(',')}
      on conflict (material_code) do update set
        legacy_code = coalesce(excluded.legacy_code, materials.legacy_code),
        normalized_name = excluded.normalized_name,
        category = excluded.category,
        manufacturer = excluded.manufacturer,
        manufacturer_p_n = excluded.manufacturer_p_n,
        default_package = excluded.default_package,
        lifecycle_status = excluded.lifecycle_status,
        source_import_job_id = excluded.source_import_job_id,
        is_active = excluded.is_active,
        library_order = excluded.library_order,
        updated_at = now()
      returning id, material_code`,
      values,
    )
    for (const row of result.rows) materialIds.set(row.material_code, row.id)
  }

  const ids = [...materialIds.values()]
  for (const idGroup of chunk(ids, 10000)) {
    await client.query('delete from material_parameters where material_id = any($1::uuid[])', [idGroup])
    await client.query('delete from material_aliases where material_id = any($1::uuid[])', [idGroup])
  }

  for (const group of chunk(records, 600)) {
    const values: unknown[] = []
    const placeholders = group
      .map((record) => {
        const materialId = materialIds.get(record.materialCode)
        if (!materialId) return ''
        const base = values.length
        values.push(
          materialId,
          record.parameters.category,
          record.parameters.package,
          // 封装键在这里自己补：整份导入直接写表，不经过集合的钩子
          packageKeyOf(record.parameters.package),
          record.parameters.capacitance,
          record.parameters.resistance,
          record.parameters.tolerance,
          record.parameters.voltage,
          record.parameters.power,
          record.parameters.inductance,
          record.parameters.temperature,
          JSON.stringify(record.parameters.extraParameters),
        )
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}::jsonb, now(), now())`
      })
      .filter(Boolean)

    if (placeholders.length === 0) continue
    await client.query(
      `insert into material_parameters (
        material_id, category, package, package_key, capacitance, resistance, tolerance, voltage, power,
        inductance, temperature, extra_parameters, created_at, updated_at
      )
      values ${placeholders.join(',')}`,
      values,
    )
  }

  // 制造商 PN 重建为主别名（与 CLI 行为一致）
  const aliasRecords = records.filter((record) => record.manufacturerPN && materialIds.has(record.materialCode))
  for (const group of chunk(aliasRecords, 900)) {
    const values: unknown[] = []
    const placeholders = group.map((record) => {
      const base = values.length
      values.push(materialIds.get(record.materialCode), 'manufacturerPN', record.manufacturerPN, record.manufacturer, true)
      return `($${base + 1}, $${base + 2}::enum_material_aliases_alias_type, $${base + 3}, $${base + 4}, $${base + 5}, now(), now())`
    })

    await client.query(
      `insert into material_aliases (
        material_id, alias_type, alias_value, vendor_name, is_primary, created_at, updated_at
      )
      values ${placeholders.join(',')}`,
      values,
    )
  }

  return materialIds
}

// Worker 入口：对象存储取文件 → 直连 PG 批量写入（幂等 upsert）
export const processMaterialImport = async (job: Job<AdminImportJobData>) => {
  const payload = await getPayloadClient()
  const { importJobId, storedFileId } = job.data
  try {
    await markImportRunning(importJobId)
    const materialized = await materializeStoredFile(payload, storedFileId)
    const { tempFile, sha256 } = materialized
    try {
      const { records, staging } = await readMaterialSource(tempFile)
      if (records.length === 0) throw new Error('未从物料库文件中识别到任何数据行，请检查表头（物料编号/物料名称列）。')

      const client = new Client({ connectionString: process.env.DATABASE_URL })
      await client.connect()
      let committed = 0
      try {
        // 会话级咨询锁：两个导入同时写物料表时，后到的等先到的写完再查「已有没有」，
        // 否则两边都按旧库分配顺序号、核对唯一性，各写各的（命令行入口与这里同一把锁）
        await lockMaterialImport(client)
        try {
          await client.query('begin')
          await client.query('delete from staging_material_records where import_job_id = $1', [importJobId])
          // 顺序号分配与唯一性核对在事务内、staging 写入之前：撞号的行带着原因进暂存，不参与 upsert
          const writable = await assignMaterialCodes(client, records, staging)
          await insertMaterialStagingRows(client, staging, importJobId, storedFileId)
          const materialIds = await upsertMaterialsWithParams(client, writable, importJobId)
          committed = materialIds.size
          await client.query("update staging_material_records set validation_status = 'committed', updated_at = now() where import_job_id = $1 and validation_status = 'valid'", [importJobId])
          await client.query('commit')
        } catch (error) {
          await client.query('rollback')
          throw error
        } finally {
          await unlockMaterialImport(client)
        }
      } finally {
        await client.end()
      }

      const finalStats = {
        committed,
        total: staging.length,
        invalid: staging.filter((record) => record.validationStatus === 'invalid').length,
        skipped: staging.filter((record) => record.validationStatus === 'skipped').length,
        sha256,
        mode: 'pg-fast-upsert',
      }
      await markImportCompleted(importJobId, finalStats)
      return finalStats
    } finally {
      await materialized.cleanup()
    }
  } catch (error) {
    await markImportFailed(importJobId, error, job.attemptsMade + 1)
    throw error
  }
}

export const sha256OfFile = async (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex')
