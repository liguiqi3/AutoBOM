import { headers as getHeaders } from 'next/headers'

import { createBoard, listBoards, oversizeLimitMessage, SOLDER_MAX_FILE_BYTES, type UploadFileInput } from '@/modules/solder'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 焊接板（清单第 194 节，BOM焊接）。
// POST：multipart/form-data 上传——title?、placements（贴装坐标，可多份：顶面、底面各一份）、bom?（BOM 表）、
//       outline?（板框 DXF）、ibomHtml?（别人用 InteractiveHtmlBom 导出的网页）。
//       解析在请求里同步做完（按判断先做：位号几千以内的解析与建 pcbdata 都是毫秒级，见 modules/solder/services/limits.ts
//       的注释）；大小与空文件在这里把守，格式识别、位号上限与权限点在服务里（boards.ts）。
// GET：列表（分页），按集合的数据范围只列当前账号能看的板子
const OVERSIZED = '\u0000oversized\u0000'

// 读一个文件字段：超限与空文件打上标记（调用方统一给读得懂的提示，文件名原样回给调用方）
const readFile = async (value: FormDataEntryValue | null): Promise<UploadFileInput | null> => {
  if (!(value instanceof File)) return null
  if (value.size > SOLDER_MAX_FILE_BYTES) return { buffer: Buffer.alloc(0), fileName: OVERSIZED + value.name, mimeType: value.type }
  return { buffer: Buffer.from(await value.arrayBuffer()), fileName: value.name, mimeType: value.type }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再使用 BOM焊接。', 401)

    const formData = await request.formData()
    const title = String(formData.get('title') || '').trim() || undefined
    const customerId = String(formData.get('customerId') || '').trim() || undefined
    const placementFiles: UploadFileInput[] = []
    for (const entry of formData.getAll('placements')) {
      const file = await readFile(entry)
      if (file) placementFiles.push(file)
    }
    const bomFile = await readFile(formData.get('bom'))
    const outlineFile = await readFile(formData.get('outline'))
    const ibomFile = await readFile(formData.get('ibomHtml'))

    for (const file of [...placementFiles, bomFile, outlineFile, ibomFile]) {
      if (!file) continue
      // 超限的 MB 数从 limits.ts 的常量算（oversizeLimitMessage），这里不写死一份 MB 数
      // （守护用例断言路由源码里不出现写死的 MB 字面量，注释也算在内）
      if (file.fileName.startsWith(OVERSIZED)) return jsonError(oversizeLimitMessage(file.fileName.slice(OVERSIZED.length)), 413)
      if (file.buffer.length === 0) return jsonError('上传文件为空。', 422)
    }

    const result = await createBoard(payload, {
      user: auth.user,
      title,
      customerId,
      placementFiles,
      bomFile: bomFile ?? undefined,
      outlineFile: outlineFile ?? undefined,
      ibomFile: ibomFile ?? undefined,
    })
    return jsonOk({ id: result.id })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const GET = async (request: Request) => {
  try {
    const page = Number(new URL(request.url).searchParams.get('page') || '1')
    if (!Number.isInteger(page) || page < 1 || page > 100000) return jsonError('请求参数不合法。', 422)
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再使用 BOM焊接。', 401)
    return jsonOk(await listBoards(payload, { user: auth.user, page }))
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
