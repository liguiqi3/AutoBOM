import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { API_FILE_KINDS, listStoredFilesForApi } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 文件管理（清单第 194 节）。可见范围：这个密钥所属账号上传的（stored-files.uploadedBy）、按角色的数据范围
// 有权看的 BOM 原始文件（bom-files 的读取范围），或按同一条范围看得见的对比记录里的两个上传文件
// （compare-sessions 的读取范围）；kind 是枚举（bom / compare，焊接板子的文件以后再加）。
// 每一项带编号、种类、文件名、大小、哈希、客户、上传时间、引用它的记录（哪份 BOM、哪条对比记录）与引用状态
const listSchema = z.object({
  // 按种类筛：bom BOM 的原始文件，compare 对比记录里的两个上传文件
  kind: z.enum(API_FILE_KINDS).optional(),
  customerId: z.uuid().optional(),
  // 上传时间的范围（含边界），ISO 8601
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  // 按文件名搜（原始文件名或存储文件名的包含匹配）
  q: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

// GET /api/v1/files：文件库的清单，按当前调用者的可见范围，新的在前
export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const query = listSchema.parse(Object.fromEntries(new URL(request.url).searchParams))
    const result = await listStoredFilesForApi(payload, { ...query, user: auth.actor })
    return NextResponse.json(
      {
        success: true,
        data: result.data,
        pagination: { page: result.page, limit: result.limit, totalDocs: result.totalDocs, totalPages: result.totalPages },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
