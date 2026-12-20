// 解析适配：把 @autobom/importers 的「BOM焊接」解析函数换成模块自己的形状与错误
//（viewerTemplate.ts 只另引它的 pcbdata 结构版本常量 PCBDATA_IBOM_VERSION）。
// 导入器包解析函数的语义：
//   * parsePickAndPlace(...).units 是源文件声明的单位族（mm | mil；inch 来源按 mm 报告并带警告），
//     placements 的 x / y 一律已经是毫米——这边不再做单位换算；
//   * Y 轴翻转（AD 坐标系 → ibom 坐标系）与旋转角都在 buildPcbdata 里处理好了，这边不再翻、不再改角度；
//   * 没有板框时 buildPcbdata 只填 edges_bbox（edges 为空，stats.fallbackBbox 记认不出尺寸码的元器件数），
//     板框与元器件都没有时抛 422 的结构化错误（inputError，文案是解析侧的中文原句）；
//   * 解析函数认不出的格式抛带 422 状态的 inputError：文案原样回给调用方（在 i18n/apiMessages 登记了译文），
//     probe 的 reason 同样原样用——这边不自己猜原因；
//   * BOM 独有的位号（坐标文件里没有的）进 pcbdata.bom.skippedRefs——左表按它补一行说明。
// 归一化（这边唯一加的东西）：给 pcbdata 补上固定列序的 bom.fields（['Value', 'Footprint']，每个位号一条）。
// buildPcbdata 自己不产出 fields，左表与查看器都要按位号取值与封装；ibom 网页带来的 fields 列序随原页面
// 的 config.fields 走，这里按原列序折算成固定列序，后面所有代码只认固定列序
import {
  buildPcbdata,
  extractIbomPage,
  parseOutlineDxf,
  parsePickAndPlace,
  parseSolderBom,
  PCBDATA_FORMAT_VERSION,
  probeOutline,
  probePickAndPlace,
  type OutlineDrawing,
  type PcbData,
  type PcbdataStats,
  type SolderBomRow,
  type SolderPlacement,
} from '@autobom/importers'

import { PublicError } from '@/lib/utils/errors'

// 模块自己的 pcbdata：在导入器的 PcbData 上要求 bom.fields（固定列序 ['Value', 'Footprint']）
export type SolderPcbData = PcbData & {
  bom: PcbData['bom'] & { fields: Record<string, string[]> }
}

// 模块自己的形状：与导入器的类型同构，合并后直接沿用
export type { SolderPlacement, SolderBomRow, OutlineDrawing }
// pcbdata 结构版本：建记录时写进 solder-boards 的 formatVersion 字段
export { PCBDATA_FORMAT_VERSION }

// 别人导出的 ibom 网页取不出数据时的说法：extractIbomPage 对「不是 ibom 网页」与「开了 LZString 压缩的网页」
// 都回 null（压缩页面不支持提取，见导入器 ibomPage.ts 顶部的说明），两种原因在这句里如实说明，不替调用方挑一个
const IBOM_EXTRACT_FAILED = '从这个文件里取不出 InteractiveHtmlBom 的板子数据：它可能不是 ibom 导出的网页，或导出时开了压缩（压缩版不支持提取）；请用不勾压缩的导出再试。'

// 固定列序：归一化后的 bom.fields[id] 第 0 格是值、第 1 格是封装（左右表与查看器的 config.fields 都按它）

// 按贴装 + BOM 行给每个 footprints 下标补 fields（与 buildPcbdata 的分组同一套取值口径：
// 值 = BOM 行的 value，缺了用贴片注释；封装 = BOM 行的 footprint，缺了用贴片文件里的封装名）
const fieldsFromInputs = (placements: SolderPlacement[], bomRows: SolderBomRow[] | undefined): Record<string, string[]> => {
  const rowByRef = new Map<string, SolderBomRow>()
  for (const row of bomRows ?? []) for (const ref of row.refs) rowByRef.set(ref, row)
  const fields: Record<string, string[]> = {}
  placements.forEach((placement, id) => {
    const row = rowByRef.get(placement.ref)
    fields[String(id)] = [row?.value || placement.comment || '', row?.footprint || placement.footprint]
  })
  return fields
}

// ibom 网页的 fields 折算成固定列序：原页面 config.fields 给出列名与次序，找到 Value / Footprint 各自的下标；
// 没带 config 或列名对不上时留空（左表显示空格子，不臆测）
const fieldsFromIbomPage = (pcbdata: PcbData, config: Record<string, unknown> | undefined): Record<string, string[]> => {
  const order = Array.isArray(config?.fields) ? (config.fields as unknown[]).map((item) => String(item)) : []
  const valueIndex = order.indexOf('Value')
  const footprintIndex = order.indexOf('Footprint')
  const raw = (pcbdata.bom as { fields?: Record<string, string[]> }).fields ?? {}
  const fields: Record<string, string[]> = {}
  for (const [id, values] of Object.entries(raw)) {
    fields[id] = [valueIndex >= 0 ? values[valueIndex] ?? '' : '', footprintIndex >= 0 ? values[footprintIndex] ?? '' : '']
  }
  // 上游有的页面不给 fields（只有分组）：至少保证键存在，值留空
  for (const group of pcbdata.bom.both) for (const [, id] of group) fields[String(id)] ??= ['', '']
  return fields
}

const withFixedFields = (pcbdata: PcbData, fields: Record<string, string[]>): SolderPcbData => ({
  ...pcbdata,
  bom: { ...pcbdata.bom, fields },
})

// 贴装坐标（可多份：顶面、底面各一份）。解析失败的原因是解析侧 inputError / probe reason 的中文原句，
// 直接放 PublicError 抛出去（i18n/apiMessages 里登记了英与四语的译文）
export const parsePlacementFiles = async (files: Array<{ buffer: Buffer; fileName: string }>): Promise<{ placements: SolderPlacement[]; warnings: string[] }> => {
  const placements: SolderPlacement[] = []
  const warnings: string[] = []
  for (const file of files) {
    const probe = await probePickAndPlace(file.fileName, file.buffer)
    if (!probe.matched) throw new PublicError(probe.reason ?? `认不出的贴装坐标文件「${file.fileName}」。`, 422)
    const result = await parsePickAndPlace(file.buffer, file.fileName)
    placements.push(...result.placements)
    warnings.push(...result.warnings)
  }
  return { placements, warnings }
}

// BOM 表（可选）：认不出的扩展名与表头由解析函数自己报
export const parseBomFile = async (file: { buffer: Buffer; fileName: string }): Promise<{ rows: SolderBomRow[]; warnings: string[] }> => {
  const result = await parseSolderBom(file.buffer, file.fileName)
  return { rows: result.rows, warnings: result.warnings }
}

// 板框 DXF（可选）：只支持 ASCII 文本格式，二进制的由解析函数按结构化错误报
export const parseOutlineFile = async (file: { buffer: Buffer; fileName: string }): Promise<{ drawings: OutlineDrawing[]; warnings: string[] }> => {
  void file.fileName
  const result = parseOutlineDxf(file.buffer)
  return { drawings: result.drawings, warnings: result.warnings }
}

// 别人导出的 ibom 网页（可选的整板来源）：取不出 pcbdata 就按上面的说法拒绝；fields 折算成固定列序
export const extractIbomPageData = (file: { buffer: Buffer; fileName: string }): { pcbdata: SolderPcbData; warnings: string[] } => {
  void file.fileName
  const html = file.buffer.toString('utf8')
  const extracted = extractIbomPage(html)
  if (!extracted) throw new PublicError(IBOM_EXTRACT_FAILED, 422)
  return { pcbdata: withFixedFields(extracted.pcbdata, fieldsFromIbomPage(extracted.pcbdata, extracted.config)), warnings: [] }
}

export type BuiltBoardData = { pcbdata: SolderPcbData; stats: PcbdataStats; warnings: string[] }

// 拼 pcbdata：贴装（加可选的 BOM 与板框）。没有元器件也没有板框时，解析函数抛 422 的结构化错误
export const buildBoardPcbdata = async (input: {
  placements: SolderPlacement[]
  bomRows?: SolderBomRow[]
  outline?: OutlineDrawing[]
  title?: string
  revision?: string
}): Promise<BuiltBoardData> => {
  const built = buildPcbdata(input)
  return { pcbdata: withFixedFields(built.pcbdata, fieldsFromInputs(input.placements, input.bomRows)), stats: built.stats, warnings: built.warnings }
}

// 上传流程用的口径在 services/limits.ts；这里照旧把 probe 也导出（「认不认得这份贴装坐标 / 板框」的预检用）
export { probeOutline, probePickAndPlace }
