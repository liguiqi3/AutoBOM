// 虚构示例数据包：随公开仓库提供的物料库、真值表、示例 BOM 与清单（仓库根目录的 samples/）。
// 全部由代码生成（pnpm samples:build），客户、制造商、料号都是编的；在线演示与本地试用靠它，不再用真实的业务数据。
// 这里的模块分两类：
//   纯函数（fiction / parameters / materials / truthTable / boms / manifest / selfCheck）不碰文件系统与数据库，用例在 vitest.fast.config.mts 里跑；
//   workbooks 与 build 依赖 ExcelJS 与 JSZip，只有生成脚本与核对提交文件的用例用，不从这里导出。
// 示例包不参与任何业务规则：应用读的是生成好的工作簿，与读用户上传的文件走同一条路
export { buildMaterialCatalog, codeSegmentOfCategory, FICTION_CUSTOMERS, FICTION_MANUFACTURERS, SAMPLE_CODE_SEGMENTS, SAMPLE_CODE_SEGMENT_SIZE, sampleCode } from './fiction'
export type { MaterialSpec, SampleCodeSegment } from './fiction'
export { analyzeRow, covers, materialParameters, PARAMETER_KEYS, parameterStage, TEMPERATURE_PATTERNS, valuesOfHints } from './parameters'
export type { ParameterKey, ParameterStage, ParameterValues, RowTextInput } from './parameters'
export { buildMaterialRow, buildMaterialRows, MATERIAL_HEADERS, storedParameters } from './materials'
export type { MaterialRow } from './materials'
export { buildTruthRows, TRUTH_HEADERS } from './truthTable'
export type { TruthRow } from './truthTable'
export { buildBomSamples, NOT_APPLICABLE, sampleRows } from './boms'
export type { BomExpect, BomLine, BomRoles, BomSample, BomSheet, SheetCell, SheetRow } from './boms'
export { buildSampleManifest, manifestText } from './manifest'
export type { SampleManifest, SampleManifestEntry, SampleSeed } from './manifest'
export { checkSamplePack, checkSamplePackRows, checkWrittenSamplePack, definedRowSource, importedFileSource, importedRowSource, normalizeSampleBom, storedMaterials } from './selfCheck'
export type { CheckedRow, RowSource, StoredMaterial } from './selfCheck'
