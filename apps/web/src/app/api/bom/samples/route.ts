import { headers as getHeaders } from 'next/headers'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { listBomSamples } from '@/lib/samples/bomSamples'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 上传页「用示例文件试一试」的清单：这个部署的示例目录里有哪些 BOM 工作簿（目录、清单文件与缓存见 lib/samples/bomSamples.ts）。
// 只有能上传 BOM 的账号才看得到——示例是拿来导入的；没有配置示例目录时回空清单，上传页不出这一块
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后查看示例 BOM。', 401)
    if (!can(auth.user, 'bom.import')) return jsonError('当前账号不能上传 BOM。', 403)

    const samples = await listBomSamples()
    // 说明是数据，不按请求的语言取词：中文（note）与英文（noteEn）都给，由页面按界面语言挑。
    // customer 是清单里写的归属客户名（只有置顶的几份有）：页面用它在上传时把客户切到这一份的客户
    return jsonOk({
      samples: samples.map((sample) => ({
        id: sample.id,
        file: sample.file,
        group: sample.group,
        relPath: sample.relPath,
        size: sample.size,
        recommended: sample.recommended,
        note: sample.note,
        noteEn: sample.noteEn,
        customer: sample.customer,
      })),
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
