import { createHash } from 'crypto'

import { packageKeyOf } from '@autobom/core'
import { cellValueToPrimitive, normalizeHeader } from '@autobom/importers/shared'
import ExcelJS from 'exceljs'
import type { Job } from 'bullmq'
import { Client } from 'pg'

import { getPayloadClient } from '@/lib/payload'
import { markImportCompleted, markImportFailed, markImportRunning, materializeStoredFile } from './shared'
import type { AdminImportJobData } from './rules'

// 物料库快速导入核心（自 import-materials-fast.ts 抽取，CLI 与 Worker 共用）
// 直接 PG 批量 upsert：73,780 行实测 ~1 分钟，Payload API 逐行写入不可行

export type MaterialRecord = {
  materialCode: string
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

    const materialCode = first(raw, ['物料编号', '物料编码', 'MaterialCode'])
    const normalizedName = first(raw, ['物料名称(第二页)', '物料名称', '标准名称', 'MaterialName'])
    if (!materialCode || !normalizedName) {
      staging.push({
        rowNo,
        rawPayload: raw,
        normalizedPayload: { materialCode, normalizedName },
        validationStatus: 'invalid',
        validationErrors: [
          ...(!materialCode ? [{ field: '物料编号', message: '物料编号为空' }] : []),
          ...(!normalizedName ? [{ field: '物料名称(第二页)', message: '物料名称为空' }] : []),
        ],
        dedupeKey: materialCode,
      })
      return
    }
    if (byCode.has(materialCode)) {
      staging.push({
        rowNo,
        rawPayload: raw,
        normalizedPayload: { materialCode, normalizedName },
        validationStatus: 'skipped',
        validationErrors: [{ field: '物料编号', message: '同一文件内物料编号重复' }],
        dedupeKey: materialCode,
      })
      return
    }

    const category = first(raw, ['物料组(第三页)', '类别粗细粒度信息检索列', '类别识别结果', '类别', 'Category'])
    const packageValue =
      first(raw, ['封装描述(第二页)', '电阻封装标准化', '电容封装标准化', '分立式封装标准化', '电感封装标准化']) ??
      first(raw, ['封装', '客户封装', 'Package'])
    const tolerance = first(raw, ['电阻公差标准化', '电容公差标准化', '电感公差标准化'])

    const record: MaterialRecord = {
      materialCode,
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
    byCode.set(materialCode, record)
    const { extraParameters: _rawParameters, ...normalizedParameters } = record.parameters
    staging.push({
      rowNo,
      rawPayload: raw,
      normalizedPayload: { ...record, parameters: normalizedParameters },
      validationStatus: 'valid',
      validationErrors: [],
      dedupeKey: materialCode,
    })
  })

  return { records: [...byCode.values()], staging }
}

export const readMaterialRecords = async (file: string): Promise<MaterialRecord[]> => (await readMaterialSource(file)).records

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
export const upsertMaterialsWithParams = async (client: Client, records: MaterialRecord[], importJobId: string) => {
  const materialIds = new Map<string, string>()
  for (const group of chunk(records, 800)) {
    const values: unknown[] = []
    const placeholders = group.map((record, index) => {
      const base = values.length
      values.push(
        record.materialCode,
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
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::enum_materials_lifecycle_status, $${base + 8}, $${base + 9}, $${base + 10}, now(), now())`
    })

    const result = await client.query<{ id: string; material_code: string }>(
      `insert into materials (
        material_code, normalized_name, category, manufacturer, manufacturer_p_n, default_package,
        lifecycle_status, source_import_job_id, is_active, library_order, created_at, updated_at
      )
      values ${placeholders.join(',')}
      on conflict (material_code) do update set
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
        await client.query('begin')
        await client.query('delete from staging_material_records where import_job_id = $1', [importJobId])
        await insertMaterialStagingRows(client, staging, importJobId, storedFileId)
        const materialIds = await upsertMaterialsWithParams(client, records, importJobId)
        committed = materialIds.size
        await client.query("update staging_material_records set validation_status = 'committed', updated_at = now() where import_job_id = $1 and validation_status = 'valid'", [importJobId])
        await client.query('commit')
      } catch (error) {
        await client.query('rollback')
        throw error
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
