import { getDbPool } from '@/lib/db/pool'
import type { BomFile } from '@/payload-types'

import type { Payload } from 'payload'

// 我的 BOM（资料这一轮）：两个页签的数据来源。
// 「我上传的」按 bom-files.uploadedBy 查（走集合的访问控制：数据范围之外的不出现）；
// 「我复核过的」按人工确认记录（bom-row-reviews.reviewedBy 是本人）找他下过结论的 BOM：
// 一份 BOM 会被复核很多行，列表按 BOM 去重、带最近一次复核时间——用一条 SQL 在库里做，
// 行数不限（历史 BOM 上千行的样本里一个人能下几百条结论），再按当页的 BOM ID 回集合里按访问控制取文档

export type MyBomRow = {
  id: string
  versionLabel: string
  customer: string
  rowCount: number
  parseStatus: string
  // 「我复核过的」页签：本人最近一次给这份 BOM 下结论的时间；「我上传的」没有
  lastReviewedAt?: string | null
  updatedAt: string
}

export type MyBomsPage = {
  docs: MyBomRow[]
  totalDocs: number
  page: number
  totalPages: number
}

const DEFAULT_LIMIT = 20

const rowOf = (doc: BomFile, lastReviewedAt?: string | null): MyBomRow => ({
  id: doc.id,
  versionLabel: doc.versionLabel,
  customer: typeof doc.customer === 'object' && doc.customer !== null ? String(doc.customer.name ?? '') : '',
  rowCount: doc.rowCount ?? 0,
  parseStatus: doc.parseStatus,
  lastReviewedAt: lastReviewedAt ?? null,
  updatedAt: doc.updatedAt,
})

// 「我上传的」：uploadedBy 是本人；scope 由集合的访问控制收（scoped('bom.read', { customer })）。
// 没有「BOM：查看」权限点的账号在这里查不到任何记录——与别处按权限守口径一致
export const listMyUploadedBoms = async (
  payload: Payload,
  input: { userId: string; user: unknown; page?: number; limit?: number },
): Promise<MyBomsPage> => {
  const page = Math.max(1, input.page ?? 1)
  const limit = Math.min(100, input.limit ?? DEFAULT_LIMIT)
  const found = await payload.find({
    collection: 'bom-files',
    where: { uploadedBy: { equals: input.userId } },
    sort: '-createdAt',
    depth: 1,
    page,
    limit,
    user: input.user as never,
  })
  return {
    docs: found.docs.map((doc) => rowOf(doc as BomFile)),
    totalDocs: found.totalDocs,
    page: found.page ?? page,
    totalPages: found.totalPages ?? 1,
  }
}

// 「我复核过的」：先在库里按 bom-row-reviews.reviewedBy 找出本人在哪些 BOM 上下过结论（按 BOM 去重、
// 带最近一次复核时间与结论条数，按最近复核时间倒序分页），再按当页 BOM 回集合里按访问控制取——
// 数据范围之外的 BOM 不显示（页面口径：只能看按自己数据范围能看的）。没下过任何结论时直接回空页
export const listMyReviewedBoms = async (
  payload: Payload,
  input: { userId: string; user: unknown; page?: number; limit?: number },
): Promise<MyBomsPage> => {
  const page = Math.max(1, input.page ?? 1)
  const limit = Math.min(100, input.limit ?? DEFAULT_LIMIT)

  const pool = getDbPool()
  const totals = await pool.query<{ total: string }>(
    `SELECT COUNT(DISTINCT br."bom_file_id")::text AS total
       FROM "bom_row_reviews" rv
       JOIN "bom_rows" br ON br."id" = rv."bom_row_id"
      WHERE rv."reviewed_by_id" = $1`,
    [input.userId],
  )
  const totalDocs = Number(totals.rows[0]?.total ?? 0)
  if (totalDocs === 0) return { docs: [], totalDocs: 0, page, totalPages: 1 }

  const rows = await pool.query<{ bom_file_id: string; last_reviewed_at: Date }>(
    `SELECT br."bom_file_id",
            MAX(rv."reviewed_at") AS last_reviewed_at
       FROM "bom_row_reviews" rv
       JOIN "bom_rows" br ON br."id" = rv."bom_row_id"
      WHERE rv."reviewed_by_id" = $1
      GROUP BY br."bom_file_id"
      ORDER BY last_reviewed_at DESC
      LIMIT $2 OFFSET $3`,
    [input.userId, limit, (page - 1) * limit],
  )
  if (rows.rows.length === 0) return { docs: [], totalDocs, page, totalPages: Math.max(1, Math.ceil(totalDocs / limit)) }

  // 按访问控制取文档：数据范围之外的静默消失（列表会比 SQL 数出来的少几条，页脚的计数仍是 SQL 的——分页用 SQL 的数）
  const docs = await payload.find({
    collection: 'bom-files',
    where: { id: { in: rows.rows.map((row) => row.bom_file_id) } },
    depth: 1,
    limit,
    user: input.user as never,
  })
  const reviewedAtById = new Map(rows.rows.map((row) => [row.bom_file_id, row.last_reviewed_at]))
  return {
    docs: docs.docs.map((doc) => rowOf(doc as BomFile, reviewedAtById.get(doc.id)?.toISOString() ?? null)),
    totalDocs,
    page,
    totalPages: Math.max(1, Math.ceil(totalDocs / limit)),
  }
}
