import { APIError } from 'payload'
import type { CollectionBeforeDeleteHook, CollectionSlug, PayloadRequest, Where } from 'payload'

import { translatorOf } from '@/i18n/language'
import { type BiLabel, L, labelText } from '@/lib/payload/labels'

// 依赖项的名称：各集合的删除守卫都用这里的叫法，六种语言各一（日法德韩按英文从 lib/payload/labelTranslations.ts 取）。
// 集中定义是为了接口层也能按中文原文查出译文（i18n/apiMessages.ts）——钩子在本地调用里拿不到请求语言时，抛出的是中文
export const DEPENDENT_LABELS = {
  bom: L('BOM', 'BOMs'),
  bomRows: L('BOM 行', 'BOM rows'),
  subBomRows: L('引用它作子 BOM 的行', 'rows that reference it as a sub-BOM'),
  bomStatusTransitions: L('状态流转记录', 'status transition records'),
  matchingRuns: L('匹配运行', 'matching runs'),
  matchingCandidates: L('匹配候选', 'matching candidates'),
  manualReviews: L('人工确认', 'manual reviews'),
  rowComments: L('行评论', 'row comments'),
  materialAliases: L('物料别名', 'material aliases'),
  materialParameters: L('物料参数', 'material parameters'),
  materialUsages: L('物料使用记录', 'material usages'),
  materials: L('物料', 'materials'),
  childCategories: L('子类目', 'child categories'),
  materialChangeRequests: L('物料变更申请', 'material change requests'),
  stagedBomRows: L('BOM 暂存行', 'staged BOM rows'),
  stagedMaterialRecords: L('物料暂存记录', 'staged material records'),
  stagedRuleRecords: L('规则暂存记录', 'staged rule records'),
  stagedTruthRecords: L('真值暂存记录', 'staged truth records'),
  stagedPriceRecords: L('价格暂存记录', 'staged price records'),
  stagedCustomerRecords: L('客户暂存记录', 'staged customer records'),
  priceItems: L('价格条目', 'price items'),
  quotations: L('报价单', 'quotations'),
  quotationProfiles: L('报价条款', 'quotation profiles'),
  projects: L('项目', 'projects'),
  compareRecords: L('对比记录', 'compare records'),
} as const satisfies Record<string, BiLabel>

type Dependent = { collection: CollectionSlug; field: string; label: BiLabel }

type CountFn = (args: { collection: CollectionSlug; where: Where; overrideAccess: boolean; req?: PayloadRequest }) => Promise<{
  totalDocs: number
}>

// 删除前守卫：父记录仍有下级记录时拒绝删除，并给出可读原因。
// 这些关系在数据库层是「外键 SET NULL + 列非空」，直接删除只会触发晦涩的“事务已中止”错误；
// 业务上父记录（任务、BOM、物料、客户等）承担追溯，须先处理下级记录。
// 原因按后台界面的语言取词，依赖项的名称用 DEPENDENT_LABELS 里按语言给出的叫法
export const requireNoDependents =
  (dependents: Dependent[]): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    const count = req.payload.count as unknown as CountFn
    // 调用方在事务里时，统计也要落在同一个事务里：否则看不到事务内已经删掉、尚未提交的下级记录，守卫会误判成「仍有引用」
    const transactional = req.transactionID ? ({ transactionID: req.transactionID } as PayloadRequest) : undefined
    for (const dependent of dependents) {
      const result = await count({
        collection: dependent.collection,
        where: { [dependent.field]: { equals: String(id) } },
        overrideAccess: true,
        req: transactional,
      })
      if (result.totalDocs > 0) {
        throw new APIError(
          translatorOf(req)('adm.common.reason.dependents', { n: result.totalDocs, label: labelText(dependent.label, req.i18n?.language) }),
          422,
        )
      }
    }
  }
