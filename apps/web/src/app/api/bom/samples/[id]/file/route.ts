import { headers as getHeaders } from 'next/headers'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { findBomSample, readBomSample } from '@/lib/samples/bomSamples'
import { handleRouteError, jsonError } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 取一份示例 BOM 的内容：上传页选中示例后从这里取文件，再交给正常的上传接口（/api/bom/import），所以导入、去重、审计与手工上传完全一样。
// id 只能指到示例清单里的文件（见 findBomSample）；示例是仓库里公开的测试文件，登录且有「上传 BOM」权限即可取
export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后下载示例 BOM。', 401)
    if (!can(auth.user, 'bom.import')) return jsonError('当前账号不能上传 BOM。', 403)

    const { id } = await context.params
    const sample = await findBomSample(id)
    if (!sample) return jsonError('示例文件不存在，或者这个部署没有配置示例 BOM。', 404)

    const { buffer, contentType, filename } = await readBomSample(sample)
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Content-Length': String(buffer.length),
        // 示例文件不会变；按浏览器缓存活一小时，重复选用时不用再取一遍
        'Cache-Control': 'private, max-age=3600',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
