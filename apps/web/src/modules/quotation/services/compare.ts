// 两次计价之间的对比（清单第 163 节）：读出计价记录，交给 versionDiff.ts 的纯函数。能看报价单的人才能看，数据范围跟着报价单走
import type { Payload } from 'payload'

import type { Actor } from '@/lib/access/policy'

import { snapshotOfRevision } from './revisions'
import { QuotationError, loadQuotationFor } from './quotations'
import { diffQuotationRevisions, headOf, type QuotationDiff, type RevisionHead, type RevisionSnapshot } from './versionDiff'

// 「历次计价」里的一条：不带明细
export type QuotationRevisionView = RevisionHead & { id: string; pricedBy: string | null; pricedByName: string }

export type QuotationCompare = {
  revisions: QuotationRevisionView[]
  // 对比的两端：from 是早的那一次，to 是晚的那一次；不足两次时都是空值
  from: QuotationRevisionView | null
  to: QuotationRevisionView | null
  diff: QuotationDiff | null
}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

// 历次计价的列表不带明细（明细只在对比的两条里读）
const HEAD_SELECT = { revisionNo: true, origin: true, pricedAt: true, pricedBy: true, rateDate: true, currency: true, markupPct: true, taxRatePct: true, totals: true, totalAmount: true } as const

export const loadRevisionHeads = async (payload: Payload, quotationId: string): Promise<QuotationRevisionView[]> => {
  const found = await payload.find({
    collection: 'quotation-revisions',
    where: { quotation: { equals: quotationId } },
    sort: 'revisionNo',
    limit: 1000,
    depth: 0,
    overrideAccess: true,
    select: HEAD_SELECT,
  })
  const userIds = [...new Set(found.docs.map((doc) => relationId(doc.pricedBy)).filter(Boolean))]
  const users = userIds.length
    ? (await payload.find({ collection: 'users', where: { id: { in: userIds } }, limit: 1000, depth: 0, overrideAccess: true, select: { username: true, email: true } })).docs
    : []
  const names = new Map(users.map((user) => [String(user.id), user.username || user.email || '']))
  return found.docs.map((doc) => {
    const snapshot = snapshotOfRevision(doc as unknown as Record<string, unknown>)
    const pricedBy = relationId(doc.pricedBy) || null
    return { id: String(doc.id), ...headOf(snapshot), pricedBy, pricedByName: pricedBy ? names.get(pricedBy) ?? '' : '' }
  })
}

const loadSnapshot = async (payload: Payload, quotationId: string, revisionNo: number): Promise<RevisionSnapshot> => {
  const found = await payload.find({
    collection: 'quotation-revisions',
    where: { and: [{ quotation: { equals: quotationId } }, { revisionNo: { equals: revisionNo } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const doc = found.docs[0]
  if (!doc) throw new QuotationError(`没有第 ${revisionNo} 次计价记录。`, 404)
  return snapshotOfRevision(doc as unknown as Record<string, unknown>)
}

// 读出对比：不给 from 与 to 时是「最近的一次」对「它上一次」。前后按第几次排，总是早的一次对晚的一次
export const loadCompare = async (payload: Payload, quotationId: string, input: { from?: number | null; to?: number | null } = {}): Promise<QuotationCompare> => {
  const revisions = await loadRevisionHeads(payload, quotationId)
  if (revisions.length < 2) return { revisions, from: null, to: null, diff: null }
  const byNo = new Map(revisions.map((revision) => [revision.revisionNo, revision]))
  const to = input.to ? byNo.get(input.to) : revisions[revisions.length - 1]
  if (!to) throw new QuotationError(`没有第 ${input.to} 次计价记录。`, 404)
  const from = input.from ? byNo.get(input.from) : revisions[revisions.indexOf(to) - 1]
  if (!from) {
    if (input.from) throw new QuotationError(`没有第 ${input.from} 次计价记录。`, 404)
    throw new QuotationError('这一次计价之前没有更早的计价，不能对比。', 422)
  }
  if (from.revisionNo === to.revisionNo) throw new QuotationError('要对比的两次计价不能是同一次。', 422)
  const [earlier, later] = from.revisionNo < to.revisionNo ? [from, to] : [to, from]
  const [before, after] = await Promise.all([loadSnapshot(payload, quotationId, earlier.revisionNo), loadSnapshot(payload, quotationId, later.revisionNo)])
  return { revisions, from: earlier, to: later, diff: diffQuotationRevisions(before, after) }
}

// 历次计价的列表。先按当前账号核对能不能看这份报价单（没有权限点 403，范围外与不存在 404）
export const listQuotationRevisions = async (payload: Payload, input: { id: string; user: Actor }): Promise<QuotationRevisionView[]> => {
  await loadQuotationFor(payload, input.id, input.user)
  return loadRevisionHeads(payload, input.id)
}

// 对比。同样先核对能不能看这份报价单
export const loadQuotationCompare = async (payload: Payload, input: { id: string; user: Actor; from?: number | null; to?: number | null }): Promise<QuotationCompare> => {
  await loadQuotationFor(payload, input.id, input.user)
  return loadCompare(payload, input.id, input)
}
