import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { headers as getHeaders } from 'next/headers'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 运行时 process.cwd() 是 apps/web，仓库根目录是上两级；示例数据包随镜像走（与示例 BOM 同一做法，见 lib/samples/bomSamples.ts）
const materialSampleFile = () => path.resolve(process.cwd(), '..', '..', 'samples', 'materials.xlsx')

// 「我的物料库」的示例表（清单第 205 节）：示例数据包里的物料工作簿（虚构的数据，随仓库公开），给账号导入自己的物料时照着填。
// 要能建物料库或能做数据导入的账号才看得到；这个部署没有带示例数据包时回 404
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'libraries.own') && !can(auth.user, 'jobs.import')) return jsonError('当前账号不能导入物料库。', 403)
    const buffer = await readFile(materialSampleFile()).catch(() => null)
    if (!buffer) return jsonError('示例表不存在。', 404)
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="materials-example.xlsx"',
        'Cache-Control': 'private, max-age=300',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
