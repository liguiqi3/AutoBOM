import { headers as getHeaders } from 'next/headers'

import { requestDataImport } from '@/modules/conversion'
import { getPayloadClient } from '@/lib/payload'
import { getAdminAwareLocale } from '@/i18n/server'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 后台数据导入（PRD §6.2.12）：规则库 JSON、真值表、物料库与价格数据 Excel。接口层只负责解析 multipart，
// 权限、核对、落文件、建任务、入队都在模块服务里（见 modules/conversion/services/imports/dataImport.ts）。
// 这个接口同时服务 Payload 后台：报错语言优先取后台的语言
export const POST = async (request: Request) => {
  const locale = await getAdminAwareLocale().catch(() => undefined)
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401, undefined, locale)

    const formData = await request.formData()
    const file = formData.get('file')
    const result = await requestDataImport(payload, {
      jobType: String(formData.get('jobType') || ''),
      file: file instanceof File ? file : null,
      user: auth.user,
      // 物料导入的目标物料库（清单第 205 节）：「我的物料库」的导入与后台往私有库里导料时带上；没有时是系统库
      materialLibraryId: String(formData.get('materialLibraryId') || ''),
    })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, locale, request)
  }
}
