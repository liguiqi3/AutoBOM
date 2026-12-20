// 报价单的生成、重新计价、发布与状态流转。每一次写入都先核对权限点与数据范围，再记一条带语义的审计。
// 报价单是计算结果：草稿可以整份重新计价，发布之后只有状态会变。对外的路由只做校验与拼响应
import type { Payload } from 'payload'

import { can, canAccessCustomer, deniedMessage, type Actor } from '@/lib/access/policy'
import { withAdvisoryLock } from '@/lib/db/advisoryLock'
import { runInTransaction } from '@/lib/payload/transaction'
import { recordAudit } from '@/modules/platform'

import { allSourceLinesOf, assertRates, buildQuotation, type BuiltQuotation, currenciesNeeded, DEFAULT_PROFILE, type QuoteProfile } from './build'
import { addDays, dayOf, dayStartIso, todayDay } from './dates'
import { loadQuotationFeeContext } from './fees'
import { roundAmount } from './money'
import { loadOffers, loadRateSnapshot, nextQuoteNumber } from './priceBooks'
import { isCurrency, QUOTE_TRANSITIONS, type QuoteStatus, type RateSnapshot } from './pricing'
import { latestQuotationRevision, recordRevision, snapshotOf } from './revisions'
import { loadQuotationSource, loadQuotationSources } from './source'

export class QuotationError extends Error {
  status: number
  constructor(message: string, status = 422) {
    super(message)
    this.status = status
  }
}

// 报价日：传了就用传的（'YYYY-MM-DD'，或报价单上存的 ISO 串），没传、或不认识就用今天
const quoteDateOf = (rateDate?: string | null) => dayOf(rateDate) ?? todayDay()

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

const requirePermission = (user: Actor, permission: 'quotes.create' | 'quotes.issue') => {
  if (!can(user, permission)) throw new QuotationError(deniedMessage(permission), 403)
}

// 客户的商务条款；没有录过条款的客户用默认值
export const loadQuoteProfile = async (payload: Payload, customerId: string): Promise<QuoteProfile> => {
  const found = await payload.find({ collection: 'quotation-profiles', where: { customer: { equals: customerId } }, limit: 1, depth: 0, overrideAccess: true })
  const profile = found.docs[0]
  if (!profile) return { ...DEFAULT_PROFILE }
  return {
    currency: isCurrency(profile.currency) ? profile.currency : DEFAULT_PROFILE.currency,
    markupPct: typeof profile.markupPct === 'number' ? profile.markupPct : DEFAULT_PROFILE.markupPct,
    taxRatePct: typeof profile.taxRatePct === 'number' ? profile.taxRatePct : DEFAULT_PROFILE.taxRatePct,
    validityDays: typeof profile.validityDays === 'number' && profile.validityDays > 0 ? profile.validityDays : DEFAULT_PROFILE.validityDays,
    incoterm: profile.incoterm || '',
    paymentTerms: profile.paymentTerms || '',
    priceListId: relationId(profile.priceList) || null,
  }
}

type Computed = {
  source: NonNullable<Awaited<ReturnType<typeof loadQuotationSource>>>
  profile: QuoteProfile
  quoteDate: string
  rates: RateSnapshot
  // 加工费的上下文（现行版本、人工映射、每行解析结果与 DFM 评审）。没有现行规则库是 hasLibrary: false 的上下文
  // （报价里没有加工费这一项，不是错误）；读取失败照常抛出，与其余读取一致，不吞成「没有规则库」
  fees: Awaited<ReturnType<typeof loadQuotationFeeContext>>
  built: BuiltQuotation
}

// 给一份 BOM 计价：读来源行、条款、价格与汇率，算出明细与汇总。缺汇率、子 BOM 还不能报价时在这里就报出来，不会建出半份报价单。
// 多级 BOM（清单第 164 节）：行上引用的子 BOM 一并读进来，成本按层级滚上来（buildQuotation）。
// 加工费与可制造性评审（清单第 197 节）：现行规则库与人工映射在这里读（没有现行库时报价照常，只是没有加工费这一项）
export const computeQuotation = async (payload: Payload, bomFileId: string, rateDate?: string | null): Promise<Computed> => {
  const sources = await loadQuotationSources(payload, bomFileId)
  if (!sources) throw new QuotationError('BOM 不存在。', 404)
  const source = sources.root
  if (source.bomFile.parseStatus !== 'completed') throw new QuotationError('这份 BOM 还没有完成匹配，不能报价。')
  // 子 BOM 与报价的那一份同一个口径：完成了匹配才能报价。客户那一条保存引用时已经拦下，这里是第二道
  for (const sub of sources.subs.values()) {
    if (sub.bomFile.customerId !== source.bomFile.customerId) throw new QuotationError(`子 BOM「${sub.bomFile.versionLabel}」不属于这个客户，不能报价。`)
    if (sub.bomFile.parseStatus !== 'completed') throw new QuotationError(`子 BOM「${sub.bomFile.versionLabel}」还没有完成匹配，不能报价。`)
  }
  const profile = await loadQuoteProfile(payload, source.bomFile.customerId)
  const quoteDate = quoteDateOf(rateDate)
  const lines = allSourceLinesOf(sources)
  // 每一行选中的物料、以及给它做降本建议的候选物料，价格都要取：候选物料多半没有被任何一行选中，只按选中的物料取价会漏掉它们
  const books = await loadOffers(payload, {
    materialIds: lines.flatMap((line) => [line.materialId, ...line.substitutes.map((substitute) => substitute.materialId)]).filter((id): id is string => Boolean(id)),
    manufacturerPNs: lines.flatMap((line) => [line.materialManufacturerPN, ...line.substitutes.map((substitute) => substitute.materialManufacturerPN)]).filter(Boolean),
  })
  const rates = await loadRateSnapshot(payload, quoteDate)
  assertRates(currenciesNeeded(lines, books, profile), rates, quoteDate)
  // 加工费的解析与可制造性评审按全部进报价的行（含子 BOM 的行；评审按一次生产算）。
  // 没有现行规则库时上下文是 hasLibrary: false（报价照常算，只是没有加工费这一项）；读取失败不吞——
  // 吞了会把数据库抖动算成「没有加工费」的更低价并写进计价历史，之后重新计价又变另一个数
  const fees = await loadQuotationFeeContext(payload, lines)
  return { source, profile, quoteDate, rates, fees, built: buildQuotation({ lines: source.lines, subs: sources.subs, books, rates, profile, quoteDate, fees }) }
}

// 计算结果落到报价单文档上的字段（新建与重新计价共用）
const quotationFields = (computed: Computed, userId: string) => {
  const { source, profile, built, quoteDate, rates } = computed
  const { summary } = built
  return {
    customer: source.bomFile.customerId,
    bomFile: source.bomFile.id,
    project: source.bomFile.projectName,
    currency: profile.currency,
    markupPct: profile.markupPct,
    taxRatePct: profile.taxRatePct,
    // 纯日期一律存成 UTC 零点（services/dates.ts）
    rateDate: dayStartIso(quoteDate),
    incoterm: profile.incoterm,
    paymentTerms: profile.paymentTerms,
    // 用到的汇率连同生效日期一起留下：之后的汇率变化不影响这份报价，回看时也说得出是按哪天的汇率
    exchangeRates: Object.fromEntries(Object.entries(rates).map(([currency, entry]) => [currency, { rate: entry?.rate, effectiveOn: entry?.effectiveOn }])),
    itemCount: summary.itemCount,
    openRows: summary.openRows,
    noPriceCount: summary.noPriceCount,
    unmatchedCount: summary.unmatchedCount,
    materialCost: summary.materialCost,
    subtotal: summary.subtotal,
    taxAmount: summary.taxAmount,
    totalAmount: summary.total,
    marginPct: summary.marginPct,
    // 加工费与可制造性评审（清单第 197 节）：两个合计直接落列；评审结果整份存着（命中的检查项、风险、提示、涉及的行与调整额），
    // 页面的「可制造性评审」块与导出按它画，不用再算
    processingFeeTotal: summary.processingFeeTotal,
    dfmAdjustmentTotal: summary.dfmAdjustmentTotal,
    dfmReview: summary.dfmReview,
    summary,
    items: built.items.map((item) => ({
      lineNo: item.lineNo,
      level: item.level,
      parentLine: item.parentLine,
      totalQty: item.totalQty,
      subBom: item.subBom,
      bomRow: item.bomRow,
      refdes: item.refdes,
      description: item.description,
      customerPartNumber: item.customerPartNumber,
      material: item.material,
      materialCode: item.materialCode,
      manufacturerPN: item.manufacturerPN,
      manufacturer: item.manufacturer,
      category: item.category,
      qty: item.qty,
      pricingStatus: item.pricingStatus,
      priceList: item.priceListId,
      priceItem: item.priceItemId,
      priceListCode: item.priceListCode,
      priceListName: item.priceListName,
      sourceCurrency: item.sourceCurrency,
      sourceUnitPrice: item.sourceUnitPrice,
      tierQty: item.tierQty,
      unitCost: item.unitCost,
      unitPrice: item.unitPrice,
      costExtended: item.costExtended,
      extendedPrice: item.extendedPrice,
      // 加工费与可制造性调整（清单第 197 节）：单价、行金额与解析结果
      processingFeePerPiece: item.processingFeePerPiece,
      processingFeeExtended: item.processingFeeExtended,
      dfmAdjustmentPerPiece: item.dfmAdjustmentPerPiece,
      dfmExtended: item.dfmExtended,
      feeStatus: item.feeStatus,
      flags: item.flags,
      alternatives: item.alternatives,
      substitutes: item.substitutes,
    })),
    pricedAt: new Date().toISOString(),
    createdBy: userId,
  }
}

const assertCustomerAccess = (user: Actor, customerId: string) => {
  if (!canAccessCustomer(user, customerId)) throw new QuotationError('报价单不存在，或不在你的客户范围内。', 404)
}

export type CreateResult = { id: string; created: boolean; quotationId: string }

// 给一份 BOM 生成草稿报价单。同一份 BOM 已有草稿时直接返回它（批量报价时反复点击不会建出一堆重复的）
export const createQuotation = async (
  payload: Payload,
  input: { bomFileId: string; user: Actor; rateDate?: string | null; notes?: string },
): Promise<CreateResult> => {
  requirePermission(input.user, 'quotes.create')
  const source = await loadQuotationSource(payload, input.bomFileId)
  if (!source) throw new QuotationError('BOM 不存在。', 404)
  assertCustomerAccess(input.user, source.bomFile.customerId)

  const existing = await payload.find({
    collection: 'quotations',
    where: { and: [{ bomFile: { equals: input.bomFileId } }, { status: { equals: 'draft' } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) return { id: String(existing.docs[0].id), quotationId: String(existing.docs[0].id), created: false }

  const computed = await computeQuotation(payload, input.bomFileId, input.rateDate)
  const userId = String(input.user?.id ?? '')
  const quoteNo = await nextQuoteNumber(new Date().getFullYear())
  // 计价时间只算一次：报价单与它的第一条计价记录记的是同一个时刻（重新计价时凭它核对「报价单现在这一份记过没有」）
  const pricedAt = new Date().toISOString()
  const fields = { ...quotationFields(computed, userId), pricedAt }
  // 报价单与第一条计价记录一起写：不会有没有计价记录的报价单
  const created = await runInTransaction(payload, async (req) => {
    const doc = await payload.create({
      collection: 'quotations',
      data: { quoteNo, status: 'draft', notes: input.notes || '', ...fields },
      req,
      overrideAccess: true,
    })
    await recordRevision(
      payload,
      {
        quotationId: String(doc.id),
        customerId: source.bomFile.customerId,
        origin: 'create',
        snapshot: snapshotOf(fields, { revisionNo: 1, origin: 'create', pricedAt }),
        pricedBy: userId,
        exchangeRates: fields.exchangeRates,
      },
      { req },
    )
    return doc
  })
  await recordAudit(payload, {
    actor: userId,
    module: 'quotation',
    action: 'quote_create',
    targetType: 'quotations',
    targetId: String(created.id),
    afterData: { quoteNo, bomFileId: input.bomFileId, customerId: source.bomFile.customerId, total: computed.built.summary.total, items: computed.built.summary.itemCount },
    meta: { source: 'quotation-service' },
  })
  return { id: String(created.id), quotationId: String(created.id), created: true }
}

// 同一份报价单的重新计价用这一类咨询锁排队（1094864717 是 BOM 的写入锁，1094864718 是变更申请的）
const QUOTATION_REPRICE_LOCK_CLASS_ID = 1094864719

const instantOf = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  const time = value instanceof Date ? value.getTime() : new Date(value as string).getTime()
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}
const sameInstant = (a: unknown, b: unknown) => {
  const left = instantOf(a)
  const right = instantOf(b)
  return left !== null && left === right
}

// 重新计价：只有草稿。按新的价格、汇率（或指定的报价日）把明细整份重算。
// 计价之前的明细不留在报价单上：每次计价在计价记录里留一份快照（services/revisions.ts），重新计价之后能逐行对比（清单第 163 节）
export const repriceQuotation = async (payload: Payload, input: { id: string; user: Actor; rateDate?: string | null }): Promise<{ id: string }> => {
  // 同一份报价单的重新计价排成队：拿到锁之后再读报价单与它的计价记录，读到的一定是上一次重新计价提交之后的结果，
  // 不会把同一份明细补记两次、也不会记出两个同样的「第几次」
  return withAdvisoryLock(QUOTATION_REPRICE_LOCK_CLASS_ID, input.id, () => repriceLocked(payload, input))
}

const repriceLocked = async (payload: Payload, input: { id: string; user: Actor; rateDate?: string | null }): Promise<{ id: string }> => {
  requirePermission(input.user, 'quotes.create')
  const quotation = await loadQuotationRecord(payload, input.id)
  assertCustomerAccess(input.user, relationId(quotation.customer))
  if (quotation.status !== 'draft') throw new QuotationError('报价单已发布，不能重新计价。')

  const computed = await computeQuotation(payload, relationId(quotation.bomFile), input.rateDate ?? quotation.rateDate)
  const userId = String(input.user?.id ?? '')
  const pricedAt = new Date().toISOString()
  const fields = { ...quotationFields(computed, userId), pricedAt }
  const customerId = relationId(quotation.customer)
  const previousTotal = quotation.totalAmount ?? null
  const previousMaterialCost = quotation.materialCost ?? null
  await runInTransaction(payload, async (req) => {
    await payload.update({ collection: 'quotations', id: input.id, data: fields, req, overrideAccess: true })
    // 报价单计价之前的那一份还没有记过时（加上计价记录之前生成的报价单），先把它补记下来，才有「上一版」可比
    const latest = await latestQuotationRevision(payload, input.id, req)
    if (!latest || !sameInstant(latest.pricedAt, quotation.pricedAt)) {
      await recordRevision(
        payload,
        {
          quotationId: input.id,
          customerId,
          origin: 'baseline',
          snapshot: snapshotOf(quotation as unknown as Record<string, unknown>, {
            revisionNo: 0,
            origin: 'baseline',
            pricedAt: instantOf(quotation.pricedAt) ?? instantOf(quotation.createdAt) ?? pricedAt,
          }),
          pricedBy: relationId(quotation.createdBy),
          exchangeRates: quotation.exchangeRates,
        },
        { req },
      )
    }
    await recordRevision(
      payload,
      {
        quotationId: input.id,
        customerId,
        origin: 'reprice',
        snapshot: snapshotOf(fields, { revisionNo: 0, origin: 'reprice', pricedAt }),
        pricedBy: userId,
        exchangeRates: fields.exchangeRates,
      },
      { req },
    )
  })
  await recordAudit(payload, {
    actor: userId,
    module: 'quotation',
    action: 'quote_reprice',
    targetType: 'quotations',
    targetId: input.id,
    afterData: { previousTotal, previousMaterialCost, total: computed.built.summary.total, materialCost: computed.built.summary.materialCost, rateDate: computed.quoteDate },
    meta: { source: 'quotation-service' },
  })
  return { id: input.id }
}

// 发布：草稿才能发布；还有没匹配的行时不让发（那些行没有物料，报出去的价是错的）；缺价的行要显式确认才带着发
export const issueQuotation = async (
  payload: Payload,
  input: { id: string; user: Actor; allowUnpriced?: boolean },
): Promise<{ id: string; validUntil: string }> => {
  requirePermission(input.user, 'quotes.issue')
  const quotation = await loadQuotationRecord(payload, input.id)
  assertCustomerAccess(input.user, relationId(quotation.customer))
  if (quotation.status !== 'draft') throw new QuotationError('只有草稿可以发布。')
  const openRows = Number(quotation.openRows ?? 0)
  const unmatched = Number(quotation.unmatchedCount ?? 0)
  if (openRows > 0 || unmatched > 0) {
    throw new QuotationError(`这份 BOM 还有 ${Math.max(openRows, unmatched)} 行没有匹配结果，完成复核并重新计价之后才能发布。`)
  }
  const noPrice = Number(quotation.noPriceCount ?? 0)
  if (noPrice > 0 && !input.allowUnpriced) throw new QuotationError(`有 ${noPrice} 行没有价格。补上价格后重新计价，或确认带着缺价发布。`, 409)

  // 有效期按客户条款算（发布时生效）
  const profile = await loadQuoteProfile(payload, relationId(quotation.customer))
  const validUntil = addDays(todayDay(), profile.validityDays)
  await payload.update({ collection: 'quotations', id: input.id, data: { status: 'issued', issuedAt: new Date().toISOString(), validUntil: dayStartIso(validUntil) }, overrideAccess: true })
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'quotation',
    action: 'quote_issue',
    targetType: 'quotations',
    targetId: input.id,
    afterData: { total: quotation.totalAmount ?? null, validUntil, allowUnpriced: Boolean(input.allowUnpriced) },
    meta: { source: 'quotation-service' },
  })
  return { id: input.id, validUntil }
}

// 有了结果：接受、拒绝，或作废（草稿与已发布的都可以作废）
export const decideQuotation = async (
  payload: Payload,
  input: { id: string; user: Actor; status: Exclude<QuoteStatus, 'draft' | 'issued'> },
): Promise<{ id: string; status: QuoteStatus }> => {
  requirePermission(input.user, 'quotes.issue')
  const quotation = await loadQuotationRecord(payload, input.id)
  assertCustomerAccess(input.user, relationId(quotation.customer))
  const current = quotation.status as QuoteStatus
  if (!QUOTE_TRANSITIONS[current]?.includes(input.status)) throw new QuotationError(`报价单现在是「${current}」，不能改成「${input.status}」。`)
  await payload.update({ collection: 'quotations', id: input.id, data: { status: input.status, decidedAt: new Date().toISOString() }, overrideAccess: true })
  await recordAudit(payload, {
    actor: String(input.user?.id ?? ''),
    module: 'quotation',
    action: `quote_${input.status}`,
    targetType: 'quotations',
    targetId: input.id,
    afterData: { previousStatus: current, status: input.status },
    meta: { source: 'quotation-service' },
  })
  return { id: input.id, status: input.status }
}

// 按当前账号的访问控制读一份报价单（数据范围随角色生效）：范围外的与不存在的一样是 404
export const loadQuotationFor = async (payload: Payload, id: string, user: Actor) => {
  if (!can(user, 'quotes.read')) throw new QuotationError(deniedMessage('quotes.read'), 403)
  try {
    return await payload.findByID({ collection: 'quotations', id, depth: 1, overrideAccess: false, user: user as never })
  } catch {
    throw new QuotationError('报价单不存在，或不在你的客户范围内。', 404)
  }
}

export const loadQuotationRecord = async (payload: Payload, id: string) => {
  try {
    return await payload.findByID({ collection: 'quotations', id, depth: 0, overrideAccess: true })
  } catch {
    throw new QuotationError('报价单不存在。', 404)
  }
}

// 金额展示用的汇总（列表页的卡片、详情页的头）
export const totalsOf = (quotation: { materialCost?: number | null; subtotal?: number | null; taxAmount?: number | null; totalAmount?: number | null; marginPct?: number | null }) => ({
  materialCost: roundAmount(quotation.materialCost ?? 0),
  subtotal: roundAmount(quotation.subtotal ?? 0),
  taxAmount: roundAmount(quotation.taxAmount ?? 0),
  total: roundAmount(quotation.totalAmount ?? 0),
  marginPct: roundAmount(quotation.marginPct ?? 0),
})
