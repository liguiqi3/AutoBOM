import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { requestDataImport } from '@/modules/conversion'

export const runtime = 'nodejs'

// 客户列表导入（清单第 208 节）：multipart/form-data，字段 file（.xlsx / .xlsm）。走与后台数据导入同一套队列与 Worker：
// 解析行先进暂存，校验通过再按编码 / 名称更新或新建客户；受理后回 importJobId，进度看 /import-jobs/{id}
export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    let formData: FormData
    try {
      formData = await request.formData()
    } catch {
      return jsonError('请使用 multipart/form-data 上传客户表（字段 file）。', 422)
    }
    const file = formData.get('file')
    if (!(file instanceof File)) return jsonError('缺少 file 字段（请使用 multipart/form-data 上传客户表）。', 422)
    const result = await requestDataImport(payload, { jobType: 'customer_import', file, user: auth.user })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
