import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { isSupportedWorkbookExtension } from '@autobom/importers/shared/workbook-support'
import { APIError } from 'payload'
import type { Payload } from 'payload'

import { deniedMessage, type Actor } from '@/lib/access/policy'
import {
  canImportIntoLibrary,
  captureLibrarySnapshot,
  resolveMaterialLibrary,
  type SnapshotMaterial,
  type SnapshotParameter,
} from '@/modules/materials'

import { readMaterialSource, type MaterialRecord } from './materials'

// 导入前预览（清单第 207 节）：把上传的工作簿按导入器同一套解析读一遍，与目标物料库里的当前物料逐只比对，
// 给出新增、修改（列变了的字段）、无变化与无效 / 跳过的行数，不写库、不建任务。
// 按工作簿原文的物料编码对：系统库料上还留着原编号（legacyCode），私有库的编码就是工作簿原文。
// 权限与真实导入一致（canImportIntoLibrary）

export const PREVIEW_MAX_CHANGES = 100

export type MaterialImportPreview = {
  total: number
  valid: number
  invalid: number
  skipped: number
  added: number
  changed: number
  unchanged: number
  changes: {
    added: string[]
    changed: Array<{ code: string; fields: string[] }>
    invalid: Array<{ rowNo: number; messages: string[] }>
  }
  truncated: boolean
}

const text = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

const previewOf = (record: MaterialRecord, previous: SnapshotMaterial | undefined, previousParams: SnapshotParameter | undefined): string[] => {
  if (!previous) return ['__new__']
  const fields: string[] = []
  const pairs: Array<[string, unknown, unknown]> = [
    ['normalizedName', record.normalizedName, previous.normalizedName],
    ['category', record.category, previous.category],
    ['manufacturer', record.manufacturer, previous.manufacturer],
    ['manufacturerPN', record.manufacturerPN, previous.manufacturerPN],
    ['defaultPackage', record.defaultPackage, previous.defaultPackage],
    ['lifecycleStatus', record.lifecycleStatus, previous.lifecycleStatus],
    ['processCategory', record.processCategory, previous.processCategory],
    ['packageFamily', record.packageFamily, previous.packageFamily],
    ['processingFeeCodeRaw', record.processingFeeCode.raw, previous.processingFeeCodeRaw],
    ['processingFeeCodeKey', record.processingFeeCode.key, previous.processingFeeCodeKey],
    ['libraryTotalCost', record.libraryTotalCost, previous.libraryTotalCost],
    ['parameters.capacitance', record.parameters.capacitance, previousParams?.capacitance],
    ['parameters.resistance', record.parameters.resistance, previousParams?.resistance],
    ['parameters.tolerance', record.parameters.tolerance, previousParams?.tolerance],
    ['parameters.voltage', record.parameters.voltage, previousParams?.voltage],
    ['parameters.power', record.parameters.power, previousParams?.power],
    ['parameters.inductance', record.parameters.inductance, previousParams?.inductance],
    ['parameters.temperature', record.parameters.temperature, previousParams?.temperature],
  ]
  for (const [field, next, before] of pairs) {
    if (text(next).trim() !== text(before).trim()) fields.push(field)
  }
  return fields
}

export const previewMaterialImport = async (
  payload: Payload,
  input: { user: Actor; libraryId: string; file: File },
): Promise<MaterialImportPreview> => {
  const file = input.file
  if (!file) throw new APIError('请选择导入文件。', 422)
  if (file.size <= 0) throw new APIError('上传文件为空。', 422)
  const max = Number(process.env.BOM_UPLOAD_MAX_BYTES || 200 * 1024 * 1024)
  if (file.size > max) throw new APIError(`文件超过大小限制：${Math.round(max / 1024 / 1024)} MB。`, 413)
  if (!isSupportedWorkbookExtension(file.name)) throw new APIError('仅支持 .xlsx / .xlsm 文件。', 422)

  const library = await resolveMaterialLibrary(payload, { user: input.user, libraryId: input.libraryId })
  if (!(await canImportIntoLibrary(payload, input.user, library))) throw new APIError(deniedMessage('jobs.import'), 403)

  const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-material-preview-'))
  const tempFile = path.join(dir, 'upload.xlsx')
  try {
    await writeFile(tempFile, Buffer.from(await file.arrayBuffer()))
    const { records, staging } = await readMaterialSource(tempFile, { codeMode: 'own' })
    const snapshot = await captureLibrarySnapshot(String(library.id))
    const byCode = new Map(snapshot.materials.map((item) => [item.materialCode, item]))
    const byCodeLower = new Map(snapshot.materials.map((item) => [item.materialCode.toLowerCase(), item]))
    const byLegacy = new Map(snapshot.materials.filter((item) => item.legacyCode).map((item) => [String(item.legacyCode), item]))
    const byLegacyLower = new Map(snapshot.materials.filter((item) => item.legacyCode).map((item) => [String(item.legacyCode).toLowerCase(), item]))
    const paramsByCode = new Map(snapshot.parameters.map((item) => [item.materialCode, item]))

    const added: string[] = []
    const changed: Array<{ code: string; fields: string[] }> = []
    let unchanged = 0
    for (const record of records) {
      const sourceCode = record.legacyCode || record.materialCode
      const previous =
        byCode.get(record.materialCode) ?? byLegacy.get(sourceCode) ?? byCodeLower.get(sourceCode.toLowerCase()) ?? byLegacyLower.get(sourceCode.toLowerCase())
      const previousParams = previous ? paramsByCode.get(previous.materialCode) : undefined
      const fields = previewOf(record, previous, previousParams)
      if (fields[0] === '__new__') added.push(sourceCode)
      else if (fields.length > 0) changed.push({ code: sourceCode, fields })
      else unchanged += 1
    }
    const invalidRows = staging
      .filter((row) => row.validationStatus === 'invalid')
      .map((row) => ({ rowNo: row.rowNo, messages: row.validationErrors.map((error) => `${error.field}：${error.message}`) }))
    const skipped = staging.filter((row) => row.validationStatus === 'skipped').length
    const truncated = added.length > PREVIEW_MAX_CHANGES || changed.length > PREVIEW_MAX_CHANGES || invalidRows.length > PREVIEW_MAX_CHANGES
    return {
      total: staging.length,
      valid: records.length,
      invalid: invalidRows.length,
      skipped,
      added: added.length,
      changed: changed.length,
      unchanged,
      changes: {
        added: added.slice(0, PREVIEW_MAX_CHANGES),
        changed: changed.slice(0, PREVIEW_MAX_CHANGES),
        invalid: invalidRows.slice(0, PREVIEW_MAX_CHANGES),
      },
      truncated,
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
