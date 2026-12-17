import { headers as getHeaders } from 'next/headers'
import type { Payload } from 'payload'

import type { StoredFile, User } from '@/payload-types'
import { recordAudit } from '@/modules/platform'
import { APPROVAL_MESSAGES, exportBlockedBomIds } from '@/modules/review'
import { accessibleCustomerIds, can, canAccessCustomer } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { getObjectBuffer, isObjectMissingError } from '@/lib/storage/objectStorage'
import { handleRouteError, jsonError, PublicError } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 记录在、对象不在（存储被清理过，或从备份恢复时只恢复了数据库）：回一句看得懂的说明与该怎么办
const OBJECT_MISSING_MESSAGE = '文件的内容已经不在对象存储里了（文件库里的记录还在）。请联系管理员做一次存储对账。'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 普通用户：文件若关联其客户范围内的 BOM（源文件）或该客户的转化结果（导出文件）则放行
const canUserAccessStoredFile = async (payload: Payload, user: User, storedFile: StoredFile) => {
  const customerIds = accessibleCustomerIds(user)
  if (customerIds.length === 0) return false

  const bomFiles = await payload.find({
    collection: 'bom-files',
    where: { file: { equals: storedFile.id } },
    limit: 10,
    overrideAccess: true,
  })
  if (bomFiles.docs.some((doc) => customerIds.includes(String(relationId(doc.customer))))) return true

  // 导出文件记录在 import-jobs.finalStats.conversionFile 中，用 JSON 字段路径反查任务再取客户
  try {
    const jobs = await payload.find({
      collection: 'import-jobs',
      where: { 'finalStats.conversionFile': { equals: storedFile.id } },
      limit: 10,
      overrideAccess: true,
    })
    return jobs.docs.some((job) => {
      const stagingStats = (job.stagingStats ?? {}) as Record<string, unknown>
      return customerIds.includes(String(stagingStats.customerId ?? ''))
    })
  } catch {
    return false
  }
}

// 这份文件是不是某份报价单的导出（最近的一次，或历次导出里的一次）：是的话，有「报价单：查看」权限点、
// 并且这份报价单的客户在数据范围内就放行
const isQuotationExportFor = async (payload: Payload, user: User, storedFile: StoredFile) => {
  if (!can(user, 'quotes.read')) return false
  const quotations = await payload.find({
    collection: 'quotations',
    where: { or: [{ exportFile: { equals: storedFile.id } }, { 'exportHistory.file': { equals: storedFile.id } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return quotations.docs.some((quotation) => canAccessCustomer(user, relationId(quotation.customer)))
}

export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再下载文件。', 401)

    const storedFile = await payload.findByID({
      collection: 'stored-files',
      id,
      overrideAccess: true,
    })

    const uploaderId = relationId(storedFile.uploadedBy)
    const allowed =
      can(auth.user, 'files.read') ||
      (uploaderId && String(uploaderId) === String(auth.user.id)) ||
      (await canUserAccessStoredFile(payload, auth.user, storedFile)) ||
      // 报价单的导出文件：能看这份报价单（「报价单：查看」+ 客户在数据范围内）的人就能下载
      (await isQuotationExportFor(payload, auth.user, storedFile))
    if (!allowed) return jsonError('当前账号无权下载该文件。', 403)

    // 四眼审批（阶段 3-5）：客户要求交付前审批的 BOM，审批没通过时转化结果不能下载——有「文件库：查看」权限的人
    // 也不例外（交付前由第二人确认是一道门，不能从文件库绕过去）。这份文件是不是某份 BOM 的转化结果，按匹配运行的
    // stats.conversionFile 反查
    const conversionRuns = await payload.find({
      collection: 'matching-runs',
      where: { 'stats.conversionFile': { equals: storedFile.id } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    const blocked = await exportBlockedBomIds(
      payload,
      conversionRuns.docs.map((run) => relationId(run.bomFile)),
    )
    if (blocked.length > 0) return jsonError(APPROVAL_MESSAGES.EXPORT_BLOCKED, 403)

    // 关键文件读取可追溯（PRD §9.4 / P1-09）；审计失败不阻断下载
    await recordAudit(payload, {
      actor: auth.user.id,
      module: 'export',
      action: 'download_file',
      targetType: 'stored-files',
      targetId: id,
      afterData: { filename: storedFile.originalFilename || storedFile.filename, sourceType: storedFile.sourceType },
    })

    // 对象不在了回 404 与说明，不回 SDK 或文件系统的原文；别的读取错误照统一处理
    let buffer: Buffer
    try {
      buffer = await getObjectBuffer(storedFile.bucket, storedFile.storageKey)
    } catch (error) {
      if (isObjectMissingError(error)) throw new PublicError(OBJECT_MISSING_MESSAGE, 404)
      throw error
    }
    const filename = encodeURIComponent(storedFile.originalFilename || storedFile.filename)

    return new Response(buffer, {
      headers: {
        'Content-Type': storedFile.mimeType || 'application/octet-stream',
        'Content-Length': String(buffer.byteLength),
        'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
