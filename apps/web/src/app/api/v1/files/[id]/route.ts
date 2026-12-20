import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { deleteStoredFileForApi, getStoredFileForApi } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 文件管理（清单第 194 节）。GET /api/v1/files/{id}：一份文件的元数据（种类、文件名、大小、哈希、客户、
// 上传时间、引用它的记录与引用状态）。看不见的（不在密钥所属账号的可见范围里）按 404 回，不透露存在性
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const { id } = await context.params
    const data = await getStoredFileForApi(payload, { fileId: id, user: auth.actor })
    return NextResponse.json({ success: true, data }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

// DELETE /api/v1/files/{id}：删一条文件库记录。删除的规矩与应用一致（stored-files 的删除守卫）：
// 仍被 BOM 或对比记录引用的拒绝（422，原因读得懂），只有不再被引用的才能删；对象留在存储里由存储对账回收。
// 成功记审计。作用域 files:write 对应应用里删文件库的「数据：维护」权限点
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'files:write')
    const { id } = await context.params
    const data = await deleteStoredFileForApi(payload, { fileId: id, user: auth.actor })
    return NextResponse.json({ success: true, data }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
