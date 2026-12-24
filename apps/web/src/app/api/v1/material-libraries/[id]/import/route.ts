import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import type { User } from '@/payload-types'
import { requestDataImport } from '@/modules/conversion'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 往一个物料库里导入物料表（清单第 206 节）：multipart/form-data，字段 file（.xlsx / .xlsm）。
// 走与应用里同一套导入任务（事务外箱入队，Worker 导入）：同一个库按物料编码更新、修订号加一，私有库保留工作簿自己的编码。
// 目标库由权限与归属核对：只有「物料库：自建维护」的账号只能导自己的私有库；有「数据导入」权限的账号（管理员、物料工程师）可以导任意库。
// 同一个文件在队列保留期内重复提交不重复执行，回 200 与上一次的任务
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params

    let formData: FormData
    try {
      formData = await request.formData()
    } catch {
      return jsonError('请使用 multipart/form-data 上传物料表（字段 file）。', 422, undefined, undefined, { headers })
    }
    const file = formData.get('file')
    if (!(file instanceof File)) return jsonError('缺少 file 字段（请使用 multipart/form-data 上传 Excel 物料表）。', 422, undefined, undefined, { headers })

    const result = await requestDataImport(payload, {
      jobType: 'material_import',
      file,
      user: auth.actor as unknown as User,
      materialLibraryId: id,
    })
    return NextResponse.json(
      { success: true, data: { jobId: result.importJobId, storedFileId: result.storedFileId, status: result.status, duplicate: result.duplicate } },
      { status: result.duplicate ? 200 : 202, headers },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
