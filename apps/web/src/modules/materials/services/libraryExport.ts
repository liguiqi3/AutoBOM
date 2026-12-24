import ExcelJS from 'exceljs'
import { APIError } from 'payload'
import type { Payload } from 'payload'

import type { Actor } from '@/lib/access/policy'
import type { MaterialLibrary } from '@/payload-types'

import { LIBRARY_NOT_ACCESSIBLE, LIBRARY_NOT_FOUND, canUseLibrary, libraryScopeOf } from './libraries'
import { captureLibrarySnapshot, type SnapshotMaterial, type SnapshotParameter } from './libraryRevisions'

// 物料库导出（清单第 207 节）：把库里的物料按导入用的同一套列导出成 .xlsx，导出的文件可以再导回同一个库
// （系统库的编码已是 AB 编号，原样可用；私有库是库自己的编码）。参数按导入器认得的那几列写；
// 安装方式按工序类别写回中文词、加工费用代码写原文、总成本写库里的总成本原值

export const EXPORT_HEADERS = [
  '物料编号',
  '物料名称',
  '物料组(第三页)',
  '制造厂名称(第二页)',
  '制造商零件编号',
  '封装描述(第二页)',
  '生命周期阶段',
  '电阻阻值标准化',
  '电容容量标准化',
  '电阻公差标准化',
  '电容公差标准化',
  '电感公差标准化',
  '电容电压标准化',
  '分立式电压标准化',
  '电阻功率标准化',
  '电感量标准化',
  '电容温度特性标准化',
  '安装方式',
  '加工费用代码',
  '总成本',
] as const

const LIFECYCLE_TEXT: Record<string, string> = { active: '批量生产', trial: '试产', eol: '停产', unknown: '' }
const PROCESS_TEXT: Record<string, string> = { smt: '贴片', mi: '机插', ri: '径向插件', ai: '轴向插件', other: '其它', rivet: '铆钉', unknown: '' }

export const exportLibraryWorkbook = async (
  payload: Payload,
  input: { user: Actor; libraryId: string },
): Promise<{ buffer: Buffer; filename: string }> => {
  if (!input.user) throw new APIError('请先登录。', 401)
  const library = (await payload
    .findByID({ collection: 'material-libraries', id: input.libraryId, depth: 0, overrideAccess: true, disableErrors: true })
    .catch(() => null)) as MaterialLibrary | null
  if (!library) throw new APIError(LIBRARY_NOT_FOUND, 422)
  const scope = await libraryScopeOf(payload, input.user)
  if (!canUseLibrary(scope, String(library.id))) throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)

  const snapshot = await captureLibrarySnapshot(String(library.id))
  const paramsByCode = new Map(snapshot.parameters.map((item) => [item.materialCode, item]))
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()
  workbook.modified = new Date()
  const sheet = workbook.addWorksheet('物料库')
  sheet.addRow([...EXPORT_HEADERS]).font = { bold: true }
  const sorted = [...snapshot.materials].sort((a, b) => a.materialCode.localeCompare(b.materialCode))
  for (const item of sorted) {
    const params = paramsByCode.get(item.materialCode)
    sheet.addRow(buildRow(item, params))
  }
  EXPORT_HEADERS.forEach((_header, index) => {
    sheet.getColumn(index + 1).width = 20
  })
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
  const safeName = String(library.name || 'material-library').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)
  return { buffer, filename: `${safeName}-r${library.revision ?? 1}.xlsx` }
}

const buildRow = (item: SnapshotMaterial, params: SnapshotParameter | undefined): Array<string | number | null> => {
  const cell = (value: unknown) => (value === null || value === undefined || value === '' ? null : (value as string | number))
  return [
    cell(item.materialCode),
    cell(item.normalizedName),
    cell(item.category),
    cell(item.manufacturer),
    cell(item.manufacturerPN),
    cell(item.defaultPackage),
    cell(item.lifecycleStatus ? LIFECYCLE_TEXT[item.lifecycleStatus] ?? '' : ''),
    cell(params?.resistance),
    cell(params?.capacitance),
    cell(params?.tolerance),
    null,
    null,
    null,
    cell(params?.voltage),
    cell(params?.power),
    cell(params?.inductance),
    cell(params?.temperature),
    cell(item.processCategory ? PROCESS_TEXT[item.processCategory] ?? '' : ''),
    cell(item.processingFeeCodeRaw),
    cell(item.libraryTotalCost),
  ]
}
