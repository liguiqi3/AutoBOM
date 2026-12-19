// BOM 管理域给浏览器代码用的公开入口：只有不依赖 Node、数据库与 Payload 的部分。
// 客户端组件（'use client'）只能从这里导入——index.ts 带着集合配置，引用它会把 Payload 拉进浏览器包，编译直接报错。
// 目前只有类型（详情页数据、时间线事件）：类型在编译后不产生任何运行时引入。
// 与 index.ts 一样属于对外入口（架构守护允许直接引用）；模块内部文件之间才用相对路径

export type { BomDetailData, TimelineEvent } from './services/detail'
export type { BomLifecycleView, BomTransitionView } from './services/lifecycle'
export type { BomSubBomOption, BomSubBomRef, BomSubBomRowOption, BomSubBomSearch, BomSubBomUsage, BomSubBomView } from './services/subBom'
// 换版沿用带上子 BOM 的引用之后的结果（对比页的整批沿用）
export type { CarryOverWithReferencesResult, VersionCarryReferences } from './services/versionCarry'
export type { MergeBomsResult, SplitBomResult } from './services/mergeSplit'
export {
  BOM_DERIVATION_KINDS,
  BOM_LIFECYCLE_ACTIONS,
  BOM_LIFECYCLE_STATUSES,
  BOM_STAGES,
  type BomDerivationKind,
  type BomLifecycleAction,
  type BomLifecycleStatus,
  type BomStage,
  type BomWriteLockReason,
} from '@autobom/core'
export type {
  BomCompareReport,
  BomCompareRow,
  BomDiffFieldName,
  BomDiffKind,
  BomFieldChange,
  BomMaterialDiffEntry,
  BomMaterialDiffResult,
  BomMaterialDiffSummary,
  BomMaterialKind,
  BomMaterialSide,
  BomMaterialSwap,
  BomVersionRef,
  ComparableBomOption,
  VersionReviewSnapshot,
} from './services/versionDiff'
// 行的贴装层在浏览器里的用法（清单第 193 节）：分组取哪一个层号、层号的叫法（纯函数）
export { layerGroupOf, layerLabel } from './services/rowLayers'
// 现成可对比的版本对：纯函数（对比页的起始面板在浏览器里算）
export { listVersionPairs, type VersionPair } from './services/versionPairs'
export type { ConversionCandidateView, ConversionDiffData, ConversionDiffRow, ConversionDiffQuery } from './services/conversionDiff'
// 导入规格的结构与常量来自 @autobom/importers/shared/import-spec（零 Node 依赖的子路径；不带 /import-spec 的入口会带进 ExcelJS），
// 设计器在浏览器端直接用
export {
  IMPORT_DERIVED_TYPES,
  IMPORT_FIELD_LABELS,
  IMPORT_ROW_FILTER_TYPES,
  IMPORT_TARGET_FIELDS,
  type ImportColumnMapping,
  type ImportDerivedField,
  type ImportDerivedType,
  type ImportRowFilter,
  type ImportRowFilterType,
  type ImportSpec,
  type ImportTargetField,
} from '@autobom/importers/shared/import-spec'
export type { BomPreviewResult, BomPreviewRow, BomPreviewSheet } from '@autobom/importers'
// 两个上传文件的对比（清单第 188 节）：取舍与合并的函数、类型都来自核心包（纯函数，浏览器里可以直接用）；这里补运行时与类型的入口
export {
  diffEntryKey,
  entryNeedsChoice,
  isSamePart,
  resolutionOf,
  type ConversionState,
  type DiffChoice,
  type DiffResolution,
  type MergedBomRow,
} from '@autobom/core'
export type { BomDiffEntry, BomDiffResult, BomDiffSummary } from '@autobom/core'
export type { CompareFileMeta, CompareFileParse } from './services/fileCompare'
// 对比记录与逐行的取舍（清单第 191 节）：页面用的只有类型，写入都在服务端
export type {
  CompareChoice,
  CompareDecisionChoice,
  CompareDecisionView,
  CompareKind,
  CompareSessionListItem,
  CompareSessionView,
  CompareStatus,
} from './services/compareSessions'
export type { ImportProfileView } from './services/importProfiles'
export {
  EXPORT_ALIGNMENTS,
  EXPORT_FIELD_CATALOG,
  EXPORT_FIELD_GROUPS,
  EXPORT_FIELD_KEYS,
  EXPORT_FILENAME_VARIABLES,
  EXPORT_ROW_MODES,
  EXPORT_ROW_STATUSES,
  EXPORT_SORT_OPTIONS,
  EXPORT_TEMPLATE_PRESETS,
  type ExportAlignment,
  type ExportColumnConfig,
  type ExportFieldGroup,
  type ExportFieldOption,
  type ExportPreviewResult,
  type ExportPreviewSheet,
  type ExportRowMode,
  type ExportRowStatus,
  type ExportSheetConfig,
  type ExportSortBy,
  type ExportTemplateInput,
  type ExportTemplatePreset,
  type ExportTemplateSummary,
  type ExportTemplateView,
  // 内部数据源的判断（清单第 194 节）：设计器新增列时按它给「隐藏此列」默认值（定义在零依赖的 exportTemplateSchema.ts）
  isInternalExportSource,
} from './services/exportTemplateSchema'
