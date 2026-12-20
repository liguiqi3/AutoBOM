import { NextResponse } from 'next/server'
import { z } from 'zod'

import { canAccessCustomer, seesEverything } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, PublicError } from '@/lib/utils/http'
import { SOLDER_MAX_FILE_BYTES, createBoard, listBoards, type UploadFileInput } from '@/modules/solder'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// BOM焊接经开放接口开放（清单第 194 节）。
// POST /api/v1/solder/boards：multipart 建板子，字段与页面用的接口同名——
//   placements（贴装坐标，可多份：顶面必传、底面可选多份）、bom?（焊接 BOM）、outline?（ASCII 板框 DXF）、
//   ibomHtml?（别人用 InteractiveHtmlBom 导出的网页）、title?、customerId?。
//   限制与页面相同（单文件 10 MB、位号 20,000），解析与权限点都在服务里（modules/solder）；
//   建立人 = 密钥所属的账号（authenticateV1Request 回的 actor）。给customerId 时按密钥（账号）的客户范围核对。
// GET /api/v1/solder/boards：分页列表，q 按标题包含匹配；按账号的数据范围只列看得见的板子
const listSchema = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'solder:read')
    const query = listSchema.parse(Object.fromEntries(new URL(request.url).searchParams))
    const result = await listBoards(payload, { ...query, user: auth.actor })
    return NextResponse.json(
      {
        success: true,
        data: result.docs,
        pagination: { page: result.page, limit: query.limit, totalDocs: result.totalDocs, totalPages: result.totalPages },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'solder:write')
    const headers = rateLimitHeaders(auth.rateLimit)

    // 请求体不是 multipart/form-data（例如直接发了 JSON）时读不出表单：按 422 回一句读得懂的，不让它变成 500
    let formData: FormData
    try {
      formData = await request.formData()
    } catch {
      return jsonError('请使用 multipart/form-data 上传焊接板的文件。', 422, undefined, undefined, { headers })
    }

    const title = String(formData.get('title') || '').trim() || undefined
    const customerId = String(formData.get('customerId') || '').trim() || undefined
    if (customerId) {
      // 客户先核对再建板（与 Excel 导入同一个口径）：不存在 404，不在密钥（账号）的客户范围内 403
      const customer = await payload.findByID({ collection: 'customers', id: customerId, depth: 0, overrideAccess: true }).catch(() => null)
      if (!customer) return jsonError('指定的客户不存在。', 404, undefined, undefined, { headers })
      if (!seesEverything(auth.actor) && !canAccessCustomer(auth.actor, customerId)) {
        return jsonError('当前账号或 API 密钥无权访问该客户。', 403, undefined, undefined, { headers })
      }
    }

    const placementFiles: UploadFileInput[] = []
    for (const entry of formData.getAll('placements')) {
      if (entry instanceof File) placementFiles.push(await toUploadFile(entry))
    }
    const bomFile = await optionalFile(formData.get('bom'))
    const outlineFile = await optionalFile(formData.get('outline'))
    const ibomFile = await optionalFile(formData.get('ibomHtml'))

    const result = await createBoard(payload, {
      user: auth.actor,
      title,
      customerId,
      placementFiles,
      bomFile,
      outlineFile,
      ibomFile,
    })
    return NextResponse.json({ success: true, data: { id: result.id } }, { status: 201, headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

// 大小与空文件把守（文案与页面用的接口同一条，词典里已有六种语言）：超限 413、空文件 422，文件名原样回给调用方
const toUploadFile = async (file: File): Promise<UploadFileInput> => {
  if (file.size > SOLDER_MAX_FILE_BYTES) throw new PublicError(`文件超过大小限制（10 MB）：${file.name}。`, 413)
  if (file.size === 0) throw new PublicError('上传文件为空。', 422)
  return { buffer: Buffer.from(await file.arrayBuffer()), fileName: file.name, mimeType: file.type }
}

const optionalFile = async (value: FormDataEntryValue | null): Promise<UploadFileInput | undefined> => {
  if (!(value instanceof File)) return undefined
  return toUploadFile(value)
}
