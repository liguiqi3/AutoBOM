// 「BOM焊接」解析模块：纯函数的解析与 pcbdata 生成，不碰页面与路由（视图由工作台侧实现）。
// 数据格式照 InteractiveHtmlBom（开源项目 openscopeproject/InteractiveHtmlBom，MIT）：
// drawing / footprint / bom 行的结构见上游仓库的 DATAFORMAT.md（v2.12.0，已核对存在）：
// https://github.com/openscopeproject/InteractiveHtmlBom/blob/v2.12.0/DATAFORMAT.md
export { probePickAndPlace, parsePickAndPlace } from './pickAndPlace'
export type { PickAndPlaceResult, PickAndPlaceProbe, SolderLayer, SolderPlacement } from './pickAndPlace'
export { parseSolderBom } from './solderBom'
export type { SolderBomResult, SolderBomRow } from './solderBom'
export { parseOutlineDxf, probeOutline } from './outlineDxf'
export type { OutlineResult } from './outlineDxf'
export { estimateFootprint, estimatedPads } from './footprintEstimate'
export type { FootprintEstimate } from './footprintEstimate'
export { buildPcbdata, PCBDATA_FORMAT_VERSION, PCBDATA_IBOM_VERSION } from './pcbdata'
export type { PcbData, PcbDataBomRow, PcbDataFootprint, PcbDataPad, PcbdataStats, BuildPcbdataInput, PcbdataBuildResult } from './pcbdata'
export { extractIbomPage } from './ibomPage'
export type { ExtractedIbomPage } from './ibomPage'
export { DISPLAY_OUTLINE_WIDTH } from './drawing'
export type { OutlineDrawing } from './drawing'
export { REF_RANGE_LIMIT } from './textTable'
