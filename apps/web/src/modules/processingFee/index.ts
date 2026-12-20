// 加工费规则库（清单第 197 节）：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与脚本引用本域时一律从这里导入；模块内部文件之间才用相对导入。
// 本模块是叶子模块：不引用任何别的业务模块（核心包 @autobom/core 的 processingFee 是纯函数包，不是业务模块）；
// 审计走 platform。报价模块经这里取现行版本、人工映射与 DFM 评审

export { ProcessingFeeLists, ProcessingFeeCodeMaps, PROCESSING_FEE_GROUP } from './collections/ProcessingFee'

export * from './services/feeModel'
export {
  ProcessingFeeError,
  getActiveFeeList,
  getFeeListById,
  loadFeeResolutionContext,
  listFeeLists,
  createDraftFrom,
  replaceDraftContent,
  applyUniformUplift,
  publishFeeList,
  registerKnownFeeCodes,
  setFeeCodeMap,
  listFeeCodeMaps,
  assessBomDfm,
  seedGeneratedLibrary,
} from './services/library'
// 只有一个数据库连接（命令行导入与 Worker）时的两个入口：签名是主流程与 A 路约定的接缝（Pick<Client, 'query'>），
// 不要改；没有发布过任何版本时 loadPublishedProcessingFeeList 回 null，登记是幂等的
export { loadPublishedProcessingFeeList, registerFeeCodes, type SqlClient } from './services/sqlClient'
