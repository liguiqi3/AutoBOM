import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { previewMaterialImport } from '@/modules/conversion'

export const runtime = 'nodejs'

// 导入前预览（清单第 207 节）：POST multipart（字段 file），按导入器同一套解析读一遍并与目标库当前的物料比对，
// 回新增 / 修改 / 无变化 / 无效与跳过的行数，不写库、不建任务。权限与真实导入一致（服务里核对）
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    let formData: FormData
    try {
      formData = await request.formData()
    } catch {
      return jsonError('请使用 multipart/form-data 上传物料表（字段 file）。', 422)
    }
    const file = formData.get('file')
    if (!(file instanceof File)) return jsonError('缺少 file 字段（请使用 multipart/form-data 上传 Excel 物料表）。', 422)
    const { id } = await context.params
    return jsonOk(await previewMaterialImport(payload, { user: auth.user, libraryId: id, file }))
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
