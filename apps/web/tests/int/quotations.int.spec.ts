// @vitest-environment node
import type { Job } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { withFrozenClock } from '../helpers/frozenClock'
import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import config from '@/payload.config'
import { deniedMessage } from '@/lib/access/policy'
import type { DataScope, Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import { getQuotationQueue } from '@/lib/queue/queues'
import { getObjectBuffer } from '@/lib/storage/objectStorage'
import { assessRollback, requestRollback, rollbackBlockMessage } from '@/modules/conversion'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { decideRows } from '@/modules/review'
import {
  BATCH_LIMIT,
  createQuotation,
  createQuotationRun,
  decideQuotation,
  issueQuotation,
  listQuotations,
  listQuotableBoms,
  loadQuotationFor,
  loadQuotationRun,
  processQuotationExport,
  processQuotationRun,
  quotationKpi,
  repriceQuotation,
  requestQuotationExport,
} from '@/modules/quotation'
import type { Quotation, User } from '@/payload-types'

// 成本与报价（平台蓝图阶段 9，真实数据库）：报价单的生成、重新计价、发布与结论，权限与数据范围，批量与导出，回滚守卫。
// 夹具是一份「可以报价」的 BOM（见 helpers/seedQuotableBom）：第一行已确认、有价；第二行已确认、缺价；
// 第三行已匹配待确认；第四行已忽略。用例自建的记录全部按 ID 清理；批量与导出入队的任务在收尾时从队列里移除

type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'

const statusError = (status: number) => ({ status })
const daysLater = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10)
// 一个肯定没有任何汇率的报价日：汇率演示数据只覆盖最近 120 天
const ANCIENT_DATE = '2020-01-01'

describe('成本与报价', () => {
  let payload: Payload
  const marker = `qt-${Date.now().toString(36)}`
  const track: QuotableTrack = emptyQuotableTrack()
  const jobs: string[] = []
  const queuedJobs: string[] = []
  let engineer: Account
  let fixture: QuotableSeed
  let second: QuotableSeed
  let third: QuotableSeed
  let counter = 0
  // 用例里建的协议价表与美元价表：归档那一条要反复改它们的状态
  let agreedListId = ''
  let usdListId = ''

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  // 自定义角色 + 账号：角色只有给定的权限点与数据范围
  const account = async (permissions: Permission[], dataScope: DataScope = 'all', accessibleCustomers: string[] = []) => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `报价用例 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope, isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: { email: `qt-${marker}-${counter}@autobom.test`, password: PASSWORD, role: role.id, status: 'active', _verified: true, accessibleCustomers },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }

  const quotation = async (id: string) => payload.findByID({ collection: 'quotations', id, depth: 0, overrideAccess: true })
  const itemsOf = (record: Quotation) => (record.items || []) as unknown as Array<Record<string, unknown>>
  const auditsOf = async (targetId: string) => {
    const found = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: targetId } }, limit: 100, depth: 0, overrideAccess: true, sort: 'createdAt' })
    return found.docs.map((entry) => ({ module: entry.module, action: entry.action }))
  }
  const fakeJob = <T extends object>(data: T) => ({ data, updateProgress: async () => undefined }) as unknown as Job<T>

  beforeAll(async () => {
    payload = await getPayload({ config })
    const engineerUser = await payload.create({
      collection: 'users',
      data: { email: `qt-${marker}-engineer@autobom.test`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(engineerUser.id))
    engineer = await doc(String(engineerUser.id))
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)

    // 三份夹具：第一份走完整的复核流程；第二份只有候选、没有确认记录（范围、批量与回滚守卫用）；
    // 第三份与第二份同一个客户、还没有任何报价单（「可报价的 BOM」按范围筛选用）
    const first = await seedQuotableBom(payload, { marker, reviewedBy: String(engineer.id), ruleVersionId })
    const other = await seedQuotableBom(payload, { marker: `${marker}-other`, reviewedBy: String(engineer.id), ruleVersionId, withReviews: false })
    const another = await seedQuotableBom(payload, { marker: `${marker}-third`, reviewedBy: String(engineer.id), ruleVersionId, withReviews: false, customerId: other.seed.customerId })
    fixture = first.seed
    second = other.seed
    third = another.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...first.track[key], ...other.track[key], ...another.track[key])
  }, 120_000)

  afterAll(async () => {
    await cleanupQuotableBom(getDbPool(), track)
    // 回滚守卫用例造的导入任务；入队但没有 Worker 处理的任务从队列里移除
    await getDbPool().query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobs])
    try {
      const queue = getQuotationQueue()
      for (const jobId of queuedJobs) await queue.remove(jobId).catch(() => undefined)
      await queue.close()
    } catch {
      // 队列不可用时没有任务可移除
    }
  })

  it('生成草稿：已确认的行按阶梯价与加价率计价，缺价的行记为缺价，待确认的行按当前候选先算、计在未处理里，忽略的行不进报价；同一份 BOM 再点一次还是这一份', async () => {
    const created = await createQuotation(payload, { bomFileId: fixture.bomFileId, user: engineer, notes: '首批试产报价' })
    track.quotations.push(created.id)
    expect(created.created).toBe(true)

    const draft = await quotation(created.id)
    expect(draft.quoteNo).toMatch(/^QT-\d{4}-\d{5}$/)
    expect(draft.status).toBe('draft')
    // 三行进报价：有价的、缺价的、待确认的（它的候选物料没有价格）；忽略的那行不进
    expect(draft).toMatchObject({ currency: 'CNY', markupPct: 15, taxRatePct: 13, notes: '首批试产报价', itemCount: 3, openRows: 1, noPriceCount: 2, unmatchedCount: 0 })
    // 第一行 10 个：第一档 10 元，加价 15% 卖 11.5；材料成本 100、税前 115、税 14.95、含税 129.95
    const items = itemsOf(draft)
    expect(items.map((item) => [item.lineNo, item.pricingStatus])).toEqual([
      [1, 'priced'],
      [2, 'no_price'],
      [3, 'no_price'],
    ])
    expect(items[0]).toMatchObject({ qty: 10, tierQty: 1, unitCost: 10, unitPrice: 11.5, costExtended: 100, extendedPrice: 115, priceListCode: `${marker}-SUP` })
    // 同一行更便宜的候选（7 元）：降本建议（10 − 7）× 10 = 30
    expect((items[0].substitutes as Array<{ materialId: string; saving: number }>)[0]).toMatchObject({ materialId: fixture.cheapMaterialId, saving: 30 })
    expect(items[1]).toMatchObject({ qty: 5, pricingStatus: 'no_price', unitCost: null, unitPrice: null })
    expect(draft.summary).toMatchObject({ materialCost: 100, subtotal: 115, taxAmount: 14.95, total: 129.95, marginPct: 13.04, potentialSavings: 30, excludedCount: 1, pricedCount: 1 })
    expect(typeof draft.exchangeRates).toBe('object')

    const again = await createQuotation(payload, { bomFileId: fixture.bomFileId, user: engineer })
    expect(again).toMatchObject({ id: created.id, created: false })
    // 生成只记一条审计
    expect((await auditsOf(created.id)).filter((entry) => entry.action === 'quote_create')).toEqual([{ module: 'quotation', action: 'quote_create' }])
  })

  it('协议价优先：客户有协议价格表时按协议卖价、不加价；条款里的加价率、税率、贸易术语一起生效', async () => {
    const agreed = await payload.create({
      collection: 'price-lists',
      data: { code: `${marker}-CUS`, name: `协议价 ${marker}`, kind: 'customer', customer: fixture.customerId, currency: 'CNY', effectiveFrom: '2020-01-01T00:00:00.000Z', status: 'active', source: 'manual' },
      overrideAccess: true,
    })
    track.priceLists.push(String(agreed.id))
    agreedListId = String(agreed.id)
    const item = await payload.create({
      collection: 'price-items',
      data: { priceList: String(agreed.id), material: fixture.pricedMaterialId, manufacturerPN: `${marker}-10K`, unit: 'PCS', tiers: [{ minQty: 1, unitPrice: 9.6 }] },
      overrideAccess: true,
    })
    track.priceItems.push(String(item.id))
    const profile = await payload.create({
      collection: 'quotation-profiles',
      data: { customer: fixture.customerId, currency: 'CNY', markupPct: 20, taxRatePct: 9, validityDays: 45, incoterm: 'DDP', paymentTerms: '月结 60 天', priceList: String(agreed.id) },
      overrideAccess: true,
    })
    track.profiles.push(String(profile.id))

    const quotationId = track.quotations[0]
    await repriceQuotation(payload, { id: quotationId, user: engineer })
    const repriced = await quotation(quotationId)
    expect(itemsOf(repriced)[0]).toMatchObject({ pricingStatus: 'customer_priced', unitCost: 9.6, unitPrice: 9.6, priceListCode: `${marker}-CUS` })
    expect(repriced).toMatchObject({ markupPct: 20, taxRatePct: 9, incoterm: 'DDP', paymentTerms: '月结 60 天' })
    // 协议价 9.6 × 10 = 96；税 9% → 8.64；含税 104.64
    expect(repriced.summary).toMatchObject({ materialCost: 96, subtotal: 96, taxAmount: 8.64, total: 104.64 })
    expect(await auditsOf(quotationId)).toContainEqual({ module: 'quotation', action: 'quote_reprice' })
  })

  it('外币价格表要换算：缺汇率时报出缺哪个币种、哪天，报价单保持上一次的结果；汇率补上之后按换算后的价格比较，结果与汇率日期一起留下', async () => {
    const usd = await payload.create({
      collection: 'price-lists',
      data: { code: `${marker}-USD`, name: `美元价 ${marker}`, kind: 'supplier', currency: 'USD', effectiveFrom: '2020-01-01T00:00:00.000Z', status: 'active', source: 'manual' },
      overrideAccess: true,
    })
    usdListId = String(usd.id)
    track.priceLists.push(usdListId)
    // 同一个物料在美元价表上 1.30 美元：按 7.1 的汇率是 9.23 元，比协议价 9.6 低——协议价优先，它只进「其它来源」
    const item = await payload.create({
      collection: 'price-items',
      data: { priceList: usdListId, material: fixture.pricedMaterialId, manufacturerPN: `${marker}-10K`, unit: 'PCS', tiers: [{ minQty: 1, unitPrice: 1.3 }] },
      overrideAccess: true,
    })
    track.priceItems.push(String(item.id))

    const quotationId = track.quotations[0]
    await expect(repriceQuotation(payload, { id: quotationId, user: engineer, rateDate: ANCIENT_DATE })).rejects.toThrow(/缺少汇率：USD/)
    // 报价单还是上一次计价的结果，没有变成半份
    expect((await quotation(quotationId)).summary).toMatchObject({ subtotal: 96 })

    // 日期只写年月日：字段在写入之前统一成这一天的 UTC 零点（后台表单提交的「本地零点」时间戳也是同样的归法）
    const rate = await payload.create({
      collection: 'exchange-rates',
      data: { currency: 'USD', rate: 7.1, effectiveOn: '2019-12-01', source: 'manual' },
      overrideAccess: true,
    })
    track.exchangeRates.push(String(rate.id))
    expect(String(rate.effectiveOn)).toBe('2019-12-01T00:00:00.000Z')
    // 浏览器（西五区）在表单里选 2019-12-01，提交上来的是本地零点对应的时间戳
    const typedByBrowser = await payload.create({
      collection: 'exchange-rates',
      data: { currency: 'EUR', rate: 7.8, effectiveOn: '2019-12-01T05:00:00.000Z', source: 'manual' },
      overrideAccess: true,
    })
    track.exchangeRates.push(String(typedByBrowser.id))
    expect(String(typedByBrowser.effectiveOn)).toBe('2019-12-01T00:00:00.000Z')
    await repriceQuotation(payload, { id: quotationId, user: engineer, rateDate: ANCIENT_DATE })
    const repriced = await quotation(quotationId)
    expect(String(repriced.rateDate)).toBe(`${ANCIENT_DATE}T00:00:00.000Z`)
    // 用到的汇率连同生效日期一起留在报价单上
    expect(repriced.exchangeRates).toMatchObject({ USD: { rate: 7.1, effectiveOn: '2019-12-01' } })
    expect(itemsOf(repriced)[0]).toMatchObject({ pricingStatus: 'customer_priced', unitCost: 9.6 })
    expect((itemsOf(repriced)[0].alternatives as Array<Record<string, unknown>>)[0]).toMatchObject({ priceListCode: `${marker}-USD`, sourceCurrency: 'USD', unitPriceQuoted: 9.23 })
  })

  it('归档的、草稿的价格表不参与计价', async () => {
    const quotationId = track.quotations[0]
    // 草稿价格表：便宜得诱人，但还没生效
    const draft = await payload.create({
      collection: 'price-lists',
      data: { code: `${marker}-DRAFT`, name: `谈判中 ${marker}`, kind: 'supplier', currency: 'CNY', effectiveFrom: '2030-01-01T00:00:00.000Z', status: 'draft', source: 'manual' },
      overrideAccess: true,
    })
    track.priceLists.push(String(draft.id))
    const draftItem = await payload.create({
      collection: 'price-items',
      data: { priceList: String(draft.id), material: fixture.pricedMaterialId, manufacturerPN: `${marker}-10K`, unit: 'PCS', tiers: [{ minQty: 1, unitPrice: 0.5 }] },
      overrideAccess: true,
    })
    track.priceItems.push(String(draftItem.id))
    await repriceQuotation(payload, { id: quotationId, user: engineer })
    expect(itemsOf(await quotation(quotationId))[0]).toMatchObject({ pricingStatus: 'customer_priced', unitCost: 9.6 })

    // 三张有效的表（供应商人民币价、协议价、美元价）都归档：第一行就没有任何价格了，降本建议也跟着没了
    for (const listId of [fixture.priceListId, agreedListId, usdListId]) {
      await payload.update({ collection: 'price-lists', id: listId, data: { status: 'archived' }, overrideAccess: true })
    }
    await repriceQuotation(payload, { id: quotationId, user: engineer })
    const repriced = await quotation(quotationId)
    expect(itemsOf(repriced)[0]).toMatchObject({ pricingStatus: 'no_price', unitCost: null, unitPrice: null })
    expect(itemsOf(repriced)[0].substitutes).toEqual([])
    expect(repriced.summary).toMatchObject({ noPriceCount: 3, potentialSavings: 0, subtotal: 0 })
    // 恢复成启用，后面的用例接着用
    for (const listId of [fixture.priceListId, agreedListId, usdListId]) {
      await payload.update({ collection: 'price-lists', id: listId, data: { status: 'active' }, overrideAccess: true })
    }
  })

  it('发布：还有待确认的行时不让发；确认完、重新计价后，缺价的行要显式确认才带着发；有效期按客户条款算', async () => {
    const quotationId = track.quotations[0]
    await repriceQuotation(payload, { id: quotationId, user: engineer })
    await expect(issueQuotation(payload, { id: quotationId, user: engineer })).rejects.toMatchObject({ ...statusError(422), message: expect.stringContaining('没有匹配结果') })

    // 第三行（已匹配待确认）走真实的复核：确认第一候选（没有价格的那个物料）
    await decideRows(payload, { bomFileId: fixture.bomFileId, user: engineer, action: 'confirm_top', rowIds: [fixture.rowIds.open] })
    await repriceQuotation(payload, { id: quotationId, user: engineer })
    expect(await quotation(quotationId)).toMatchObject({ openRows: 0, unmatchedCount: 0, itemCount: 3, noPriceCount: 2 })
    await expect(issueQuotation(payload, { id: quotationId, user: engineer })).rejects.toMatchObject({ ...statusError(409), message: expect.stringContaining('2 行没有价格') })
    expect((await quotation(quotationId)).status).toBe('draft')

    const issued = await issueQuotation(payload, { id: quotationId, user: engineer, allowUnpriced: true })
    expect(issued.validUntil).toBe(daysLater(45))
    // 存的是这一天的 UTC 零点：页面上取前十位就是这一天，不会差一天
    expect(await quotation(quotationId)).toMatchObject({ status: 'issued', validUntil: `${daysLater(45)}T00:00:00.000Z` })
    // 已发布：不能再发布、不能重新计价
    await expect(issueQuotation(payload, { id: quotationId, user: engineer, allowUnpriced: true })).rejects.toMatchObject({ ...statusError(422), message: expect.stringContaining('只有草稿可以发布') })
    await expect(repriceQuotation(payload, { id: quotationId, user: engineer })).rejects.toMatchObject({ ...statusError(422), message: expect.stringContaining('已发布') })
    expect(await auditsOf(quotationId)).toContainEqual({ module: 'quotation', action: 'quote_issue' })
  })

  it('结论：已发布的可以接受、拒绝、作废；草稿只能作废；有了结论之后不能再改', async () => {
    const quotationId = track.quotations[0]
    expect(await decideQuotation(payload, { id: quotationId, user: engineer, status: 'accepted' })).toEqual({ id: quotationId, status: 'accepted' })
    expect((await quotation(quotationId)).decidedAt).toBeTruthy()
    for (const status of ['rejected', 'voided', 'accepted'] as const) {
      await expect(decideQuotation(payload, { id: quotationId, user: engineer, status })).rejects.toMatchObject({ ...statusError(422), message: expect.stringContaining('不能改成') })
    }
    expect(await auditsOf(quotationId)).toContainEqual({ module: 'quotation', action: 'quote_accepted' })

    // 这份 BOM 的草稿已经发布过了，再生成一份新的：草稿不能直接接受，可以作废
    const fresh = await createQuotation(payload, { bomFileId: fixture.bomFileId, user: engineer })
    track.quotations.push(fresh.id)
    expect(fresh.created).toBe(true)
    await expect(decideQuotation(payload, { id: fresh.id, user: engineer, status: 'accepted' })).rejects.toMatchObject({ ...statusError(422), message: expect.stringContaining('不能改成') })
    await decideQuotation(payload, { id: fresh.id, user: engineer, status: 'voided' })
    expect((await quotation(fresh.id)).status).toBe('voided')

    // 发布后拒绝、发布后作废：各自新生成一份草稿
    const rejected = await createQuotation(payload, { bomFileId: fixture.bomFileId, user: engineer })
    track.quotations.push(rejected.id)
    await issueQuotation(payload, { id: rejected.id, user: engineer, allowUnpriced: true })
    await decideQuotation(payload, { id: rejected.id, user: engineer, status: 'rejected' })
    expect((await quotation(rejected.id)).status).toBe('rejected')
    const voidedAfterIssue = await createQuotation(payload, { bomFileId: fixture.bomFileId, user: engineer })
    track.quotations.push(voidedAfterIssue.id)
    await issueQuotation(payload, { id: voidedAfterIssue.id, user: engineer, allowUnpriced: true })
    await decideQuotation(payload, { id: voidedAfterIssue.id, user: engineer, status: 'voided' })
    expect((await quotation(voidedAfterIssue.id)).status).toBe('voided')
  })

  it('权限：没有对应的权限点，生成、重新计价、发布、结论、批量、导出、读取各被拒，并点名缺的权限点；只有生成权限的账号不能发布', async () => {
    const stranger = await account(['materials.read'])
    const creator = await account(['quotes.create'])
    const accepted = track.quotations[0]
    const voided = track.quotations[1]

    await expect(createQuotation(payload, { bomFileId: fixture.bomFileId, user: stranger })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('quotes.create')) })
    await expect(repriceQuotation(payload, { id: voided, user: stranger })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('quotes.create')) })
    await expect(issueQuotation(payload, { id: voided, user: stranger, allowUnpriced: true })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('quotes.issue')) })
    await expect(decideQuotation(payload, { id: voided, user: stranger, status: 'accepted' })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('quotes.issue')) })
    await expect(createQuotationRun(payload, { bomFileIds: [fixture.bomFileId], user: stranger })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('quotes.create')) })
    await expect(requestQuotationExport(payload, { id: accepted, user: stranger, audience: 'internal' })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('quotes.read')) })
    await expect(loadQuotationFor(payload, accepted, stranger)).rejects.toMatchObject(statusError(403))

    const own = await createQuotation(payload, { bomFileId: second.bomFileId, user: creator })
    track.quotations.push(own.id)
    await expect(issueQuotation(payload, { id: own.id, user: creator, allowUnpriced: true })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('quotes.issue')) })
  })

  it('数据范围：报价单只看得到授权客户范围内的；范围外的与不存在一样是 404；列表、总览、可报价的 BOM、批量都按范围来', async () => {
    const scoped = await account(['quotes.read', 'quotes.create', 'quotes.issue', 'bom.read'], 'customers', [second.customerId])
    const nobody = await account(['quotes.read', 'quotes.create', 'quotes.issue', 'bom.read'], 'customers', [])

    // 第二、三份夹具的客户在范围内：能生成、能读；第一份的客户不在范围内：404
    const visible = await listQuotations(payload, { user: scoped, params: {} })
    expect(visible.items.length).toBeGreaterThanOrEqual(1)
    for (const item of visible.items) expect(item.customerId).toBe(second.customerId)
    expect((await loadQuotationFor(payload, visible.items[0].id, scoped)).id).toBe(visible.items[0].id)
    await expect(createQuotation(payload, { bomFileId: fixture.bomFileId, user: scoped })).rejects.toMatchObject(statusError(404))
    await expect(loadQuotationFor(payload, track.quotations[0], scoped)).rejects.toMatchObject(statusError(404))
    await expect(repriceQuotation(payload, { id: track.quotations[0], user: scoped })).rejects.toMatchObject(statusError(404))
    await expect(createQuotationRun(payload, { bomFileIds: [fixture.bomFileId, second.bomFileId], user: scoped })).rejects.toMatchObject(statusError(404))

    // 一个客户都没授权的账号：什么都看不到，而不是全部
    expect((await listQuotations(payload, { user: nobody, params: {} })).totalDocs).toBe(0)
    // 可报价的 BOM（匹配已完成、还没有草稿）：范围内的出现，范围外的不出现
    const quotable = await listQuotableBoms(payload, { user: scoped })
    expect(quotable.map((bom) => bom.id)).not.toContain(fixture.bomFileId)
    expect(quotable.map((bom) => bom.id)).toContain(third.bomFileId)
    const kpi = await quotationKpi(payload, scoped)
    expect(kpi.drafts).toBeGreaterThanOrEqual(1)
    expect(Object.values(kpi.monthTotals).every((value) => typeof value === 'number')).toBe(true)
  })

  it('集合层面：报价单不能经后台或 REST 新建、修改、删除；价格表要维护权限才能改；价格表与汇率要读权限', async () => {
    const reader = await account(['prices.read'])
    const maintainer = await account(['prices.manage'])
    const creator = await account(['quotes.create'])
    const stranger = await account(['materials.read'])

    await expect(payload.create({ collection: 'quotations', data: { quoteNo: 'QT-9999-99999', status: 'draft' } as never, user: engineer, overrideAccess: false })).rejects.toMatchObject(statusError(403))
    await expect(payload.update({ collection: 'quotations', id: track.quotations[0], data: { status: 'accepted' } as never, user: engineer, overrideAccess: false })).rejects.toMatchObject(statusError(403))
    await expect(payload.delete({ collection: 'quotations', id: track.quotations[0], user: engineer, overrideAccess: false })).rejects.toMatchObject(statusError(403))

    await expect(
      payload.create({ collection: 'price-lists', data: { code: `${marker}-X`, name: '越权', kind: 'supplier', currency: 'CNY', status: 'active' } as never, user: reader, overrideAccess: false }),
    ).rejects.toMatchObject(statusError(403))
    const list = await payload.create({ collection: 'price-lists', data: { code: `${marker}-OK`, name: '维护权限', kind: 'supplier', currency: 'CNY', status: 'active' } as never, user: maintainer, overrideAccess: false })
    track.priceLists.push(String(list.id))
    expect((await payload.find({ collection: 'price-lists', limit: 1, depth: 0, user: reader, overrideAccess: false })).totalDocs).toBeGreaterThan(0)
    await expect(payload.find({ collection: 'exchange-rates', limit: 1, depth: 0, user: stranger, overrideAccess: false })).rejects.toMatchObject(statusError(403))
    // 批量任务的进度：有发起权限的才看得到
    expect(await loadQuotationRun(payload, '00000000-0000-4000-8000-000000000000', creator)).toBeNull()
    await expect(payload.find({ collection: 'quotation-runs', limit: 1, depth: 0, user: reader, overrideAccess: false })).rejects.toMatchObject(statusError(403))
  })

  it('列表与总览：按状态、客户、编号筛选；总览按币种分开加', async () => {
    const drafts = await listQuotations(payload, { user: engineer, params: { status: 'draft' } })
    expect(drafts.items.length).toBeGreaterThanOrEqual(1)
    for (const item of drafts.items) expect(item.status).toBe('draft')
    const mine = await listQuotations(payload, { user: engineer, params: { customer: fixture.customerId } })
    expect(mine.items.length).toBeGreaterThanOrEqual(2)
    for (const item of mine.items) expect(item.customerId).toBe(fixture.customerId)
    const accepted = await listQuotations(payload, { user: engineer, params: { status: 'accepted', customer: fixture.customerId } })
    expect(accepted.items.map((item) => item.id)).toEqual([track.quotations[0]])
    const byNo = await listQuotations(payload, { user: engineer, params: { q: String((await quotation(track.quotations[0])).quoteNo) } })
    expect(byNo.items.map((item) => item.id)).toEqual([track.quotations[0]])

    const kpi = await quotationKpi(payload, engineer)
    expect(kpi.drafts).toBeGreaterThanOrEqual(1)
    expect(kpi.monthTotals.CNY ?? 0).toBeGreaterThanOrEqual(104.64)
    expect(kpi.monthSavings).toBeGreaterThanOrEqual(0)
  })

  it('批量报价：入队、逐份生成、一份失败不影响其余；进度与结果记在任务上；超出上限、空选择、范围外都被拒；处理时再核对一次触发人的权限', async () => {
    // 第三份 BOM 没有草稿（两份都已作废或拒绝）：批量会给它建一份；第二份已有草稿：跳过
    const before = (await listQuotations(payload, { user: engineer, params: { customer: second.customerId, status: 'draft' } })).totalDocs
    const run = await createQuotationRun(payload, { bomFileIds: [second.bomFileId, third.bomFileId], user: engineer })
    track.quotationRuns.push(run.id)
    queuedJobs.push(`quote-batch-${run.id}`)
    expect(run.total).toBe(2)
    expect(await payload.findByID({ collection: 'quotation-runs', id: run.id, depth: 0, overrideAccess: true })).toMatchObject({ status: 'queued', total: 2, done: 0, failed: 0 })

    // 脚本里没有 BullMQ 的 Job 对象：直接调用处理函数
    expect(await processQuotationRun(payload, fakeJob({ runId: run.id }))).toEqual({ runId: run.id, done: 2, failed: 0 })
    const finished = await payload.findByID({ collection: 'quotation-runs', id: run.id, depth: 0, overrideAccess: true })
    expect(finished).toMatchObject({ status: 'completed', total: 2, done: 2, failed: 0 })
    const results = finished.results as Array<{ bomFileId: string; quotationId: string; created: boolean }>
    expect(results.find((entry) => entry.bomFileId === second.bomFileId)?.created).toBe(false)
    expect(results.find((entry) => entry.bomFileId === third.bomFileId)?.created).toBe(true)
    for (const entry of results) track.quotations.push(entry.quotationId)
    expect((await listQuotations(payload, { user: engineer, params: { customer: second.customerId, status: 'draft' } })).totalDocs).toBe(before + 1)
    expect(await auditsOf(run.id)).toContainEqual({ module: 'quotation', action: 'quote_batch' })

    await expect(createQuotationRun(payload, { bomFileIds: [], user: engineer })).rejects.toMatchObject({ ...statusError(422), message: expect.stringContaining('没有选择') })
    const tooMany = Array.from({ length: BATCH_LIMIT + 1 }, (_, index) => `0000000${index}`.slice(-8) + '-0000-4000-8000-000000000000')
    await expect(createQuotationRun(payload, { bomFileIds: tooMany, user: engineer })).rejects.toMatchObject({ ...statusError(422), message: expect.stringContaining(`最多报价 ${BATCH_LIMIT}`) })
    await expect(createQuotationRun(payload, { bomFileIds: [second.bomFileId, '00000000-0000-4000-8000-000000000000'], user: engineer })).rejects.toMatchObject(statusError(404))

    // 处理时再核对触发人的权限：发起之后权限被收走，这一份记为失败，不建报价单
    const creator = await account(['quotes.create'])
    const revoked = await createQuotationRun(payload, { bomFileIds: [second.bomFileId], user: creator })
    track.quotationRuns.push(revoked.id)
    queuedJobs.push(`quote-batch-${revoked.id}`)
    const creatorRole = String((await payload.findByID({ collection: 'users', id: creator.id, depth: 0, overrideAccess: true })).role)
    await payload.update({ collection: 'roles', id: creatorRole, data: { permissions: ['materials.read'] }, overrideAccess: true })
    expect(await processQuotationRun(payload, fakeJob({ runId: revoked.id }))).toMatchObject({ done: 1, failed: 1 })
    const failedRun = await payload.findByID({ collection: 'quotation-runs', id: revoked.id, depth: 0, overrideAccess: true })
    expect(failedRun.status).toBe('failed')
    expect((failedRun.results as Array<{ error: string }>)[0].error).toContain(deniedMessage('quotes.create'))
  })

  it('导出：内部版带成本，客户版只有卖价；文件进对象存储、挂在报价单上，并记审计', async () => {
    const quotationId = track.quotations[0]
    const queued = await requestQuotationExport(payload, { id: quotationId, user: engineer, audience: 'internal' })
    queuedJobs.push(queued.jobId)
    const internal = await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience: 'internal' }))
    track.stored.push(internal.storedFileId)
    const after = await quotation(quotationId)
    expect(String(after.exportFile)).toBe(internal.storedFileId)
    expect(after.exportedAt).toBeTruthy()
    expect(internal.filename).toContain('内部')
    // 历次导出：第一份是内部版
    expect(after.exportHistory).toEqual([expect.objectContaining({ audience: 'internal' })])

    const read = async (storedFileId: string) => {
      const storedFile = await payload.findByID({ collection: 'stored-files', id: storedFileId, depth: 0, overrideAccess: true })
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(await getObjectBuffer(storedFile.bucket, storedFile.storageKey))
      return workbook
    }
    const headerOf = (sheet: ExcelJS.Worksheet) => {
      for (let rowNumber = 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
        const values = (sheet.getRow(rowNumber).values as unknown[]).filter((cell) => cell !== undefined && cell !== null).map(String)
        if (values.includes('位号')) return values.join(' | ')
      }
      return ''
    }
    const internalBook = await read(internal.storedFileId)
    // 「可制造性评审」页跟着评审结果走：报价单带上评审结果（现行规则库评过）才有这一页，否则没有
    const dfmSheet = (locale: string) => (locale === 'en' ? 'DFM review' : '可制造性评审')
    const hintsSheet = (locale: string) => (locale === 'en' ? 'Manufacturability notes' : '可制造性提示')
    const reviewed = Boolean((after as { dfmReview?: unknown }).dfmReview)
    expect(internalBook.worksheets.map((sheet) => sheet.name)).toEqual(
      reviewed ? ['报价单（内部）', '汇率', dfmSheet('zh'), '成本汇总', '降本建议', '其它来源'] : ['报价单（内部）', '汇率', '成本汇总', '降本建议', '其它来源'],
    )
    expect(headerOf(internalBook.getWorksheet('报价单（内部）') as ExcelJS.Worksheet)).toContain('单位成本')

    const customer = await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience: 'customer' }))
    track.stored.push(customer.storedFileId)
    const customerBook = await read(customer.storedFileId)
    expect(customerBook.worksheets.map((sheet) => sheet.name)).toEqual(reviewed ? ['报价单', '汇率', hintsSheet('zh')] : ['报价单', '汇率'])
    // 第二次导出之后第一份文件仍在历次导出里（之后的下载鉴权按它来找），最近的一份是客户版
    const twice = await quotation(quotationId)
    expect((twice.exportHistory || []).map((entry) => entry.audience)).toEqual(['internal', 'customer'])
    expect(String(twice.exportFile)).toBe(customer.storedFileId)
    expect(headerOf(customerBook.getWorksheet('报价单') as ExcelJS.Worksheet)).not.toContain('单位成本')
    expect(await auditsOf(quotationId)).toContainEqual({ module: 'quotation', action: 'quote_export' })

    // 导出语言随任务传进来：英文客户版的文件名与表名是英文，明细表头也是英文；历次导出记下每一份的语言（没带语言的是中文）
    const english = await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience: 'customer', locale: 'en' }))
    track.stored.push(english.storedFileId)
    expect(english.filename).toMatch(/-Customer version\.xlsx$/)
    const englishBook = await read(english.storedFileId)
    expect(englishBook.worksheets.map((sheet) => sheet.name)).toEqual(reviewed ? ['Quotation', 'Exchange rates', hintsSheet('en')] : ['Quotation', 'Exchange rates'])
    const englishSheet = englishBook.getWorksheet('Quotation') as ExcelJS.Worksheet
    expect(String(englishSheet.getRow(1).getCell(1).value)).toBe('Quotation no.')
    const thrice = await quotation(quotationId)
    expect((thrice.exportHistory || []).map((entry) => [entry.audience, entry.exportLocale])).toEqual([
      ['internal', 'zh'],
      ['customer', 'zh'],
      ['customer', 'en'],
    ])
  })

  it('导出 PDF：只有客户版有；文件进对象存储（PDF 的类型与文件名），历次导出与审计都记下格式；任务不带格式时出 Excel', async () => {
    const quotationId = track.quotations[0]
    // 内部版没有 PDF：发起时就拒绝，不入队（万一入了队，收尾时也要从队列里移除）
    const attempt: { jobId: string } | Error = await requestQuotationExport(payload, { id: quotationId, user: engineer, audience: 'internal', format: 'pdf' }).then(
      (queued) => queued,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    )
    if (!(attempt instanceof Error)) queuedJobs.push(attempt.jobId)
    expect(attempt).toMatchObject({ ...statusError(422), message: 'PDF 只能导出客户版。' })

    // 任务数据带着格式与语言，Worker 按它生成
    const queued = await requestQuotationExport(payload, { id: quotationId, user: engineer, audience: 'customer', format: 'pdf', locale: 'en' })
    queuedJobs.push(queued.jobId)
    expect((await getQuotationQueue().getJob(queued.jobId))?.data).toMatchObject({ quotationId, audience: 'customer', format: 'pdf', locale: 'en' })

    const pdf = await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience: 'customer', format: 'pdf', locale: 'en' }))
    track.stored.push(pdf.storedFileId)
    expect(pdf.filename).toMatch(/-Customer version\.pdf$/)
    const storedFile = await payload.findByID({ collection: 'stored-files', id: pdf.storedFileId, depth: 0, overrideAccess: true })
    expect(storedFile.mimeType).toBe('application/pdf')
    const bytes = await getObjectBuffer(storedFile.bucket, storedFile.storageKey)
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-')

    // 加这个字段之前入队的任务没有格式：出的是 Excel
    const excel = await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience: 'customer' }))
    track.stored.push(excel.storedFileId)
    expect(excel.filename).toMatch(/-客户版\.xlsx$/)
    const excelFile = await payload.findByID({ collection: 'stored-files', id: excel.storedFileId, depth: 0, overrideAccess: true })
    expect(excelFile.mimeType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')

    const after = await quotation(quotationId)
    expect((after.exportHistory || []).slice(-2).map((entry) => [entry.audience, entry.exportLocale, entry.format])).toEqual([
      ['customer', 'en', 'pdf'],
      ['customer', 'zh', 'xlsx'],
    ])
    // 最近的一份是后导出的 Excel；之前导出的 PDF 仍在历次导出里，下载鉴权按它来找
    expect(String(after.exportFile)).toBe(excel.storedFileId)
    expect((after.exportHistory || []).slice(-2)[0]?.file).toBe(pdf.storedFileId)

    const audits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: quotationId } }, { action: { equals: 'quote_export' } }] },
      limit: 100,
      depth: 0,
      overrideAccess: true,
      sort: 'createdAt',
    })
    expect(audits.docs.slice(-2).map((entry) => (entry.afterData as { format?: string } | null)?.format)).toEqual(['pdf', 'xlsx'])
  })

  it('导出：同一秒内、内容相同的两次导出复用同一条文件记录（存储键相同），历次导出各记一条', async () => {
    const quotationId = track.quotations[0]
    const before = (await quotation(quotationId)).exportHistory?.length ?? 0
    // 冻住时间：工作簿里的创建时间精确到秒，两次导出逐字节相同，存储键因此相同（v0.43.0 之前第二次会撞上唯一约束）。
    // 时刻取「现在」：原因见 withFrozenClock
    const exportInternal = async () =>
      (await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience: 'internal' }))).storedFileId
    const [first, second] = await withFrozenClock(new Date(), async () => [await exportInternal(), await exportInternal()] as const)
    track.stored.push(first)
    expect(second).toBe(first)
    const rows = await getDbPool().query('SELECT id FROM stored_files WHERE id = $1::uuid', [first])
    expect(rows.rows).toHaveLength(1)
    const after = await quotation(quotationId)
    expect(String(after.exportFile)).toBe(first)
    expect((after.exportHistory || []).slice(before)).toEqual([
      expect.objectContaining({ file: first, audience: 'internal' }),
      expect.objectContaining({ file: first, audience: 'internal' }),
    ])
  })

  it('回滚守卫：BOM 上有报价单时不能回滚它来自的那次导入，原因写明已有报价单，任务保持原状', async () => {
    // 第二份 BOM 没有确认记录（只有候选）——拦下回滚的是报价单，不是确认记录
    const job = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'bom_import', sourceHash: `${marker}-job`, status: 'completed', retryCount: 0, rollbackable: true, stagingStats: { customerId: second.customerId }, finalStats: { bomFile: second.bomFileId } },
      overrideAccess: true,
    })
    jobs.push(String(job.id))
    expect(await assessRollback(payload, job)).toEqual({ ok: false, reason: 'hasQuotations', count: 1 })
    const enqueue = vi.fn(async () => undefined)
    await expect(requestRollback(payload, { id: String(job.id), user: engineer, enqueue })).rejects.toMatchObject({
      ...statusError(422),
      message: expect.stringContaining(rollbackBlockMessage({ reason: 'hasQuotations', count: 1 }, 'zh')),
    })
    expect(enqueue).not.toHaveBeenCalled()
    const untouched = await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })
    expect(untouched.rollbackStatus).toBeNull()
    // 报价单与 BOM 都还在（这个客户名下：第二份 BOM 的一份草稿、批量给第三份建的一份）
    expect((await listQuotations(payload, { user: engineer, params: { customer: second.customerId } })).totalDocs).toBeGreaterThanOrEqual(2)
  })
})
