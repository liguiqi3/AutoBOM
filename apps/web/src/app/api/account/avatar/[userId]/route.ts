import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { loadAvatarBuffer, loadSharp, AVATAR_SIZES, type AvatarSize } from '@/modules/identity'

export const runtime = 'nodejs'

// 头像读取（资料这一轮）：GET /api/account/avatar/[userId]?size=96|192|384。
// 登录后才可读（工作台里的使用者互相看得到头像；未登录一律 401），按 ID 取、不回邮箱等账号信息，只回图片字节。
// 对象存储里只有一份 384×384 的方形正本（上传时裁好）：请求 96 / 192 时有 sharp 就现裁，没有就原样回正本。
// 换头像之后地址上的 ?v=（用户行的 avatarUpdatedAt）会变：Cache-Control 给短缓存（5 分钟），版本号一变浏览器与
// 共享缓存就会重新拉，不用等服务端清缓存。找不到头像回 404，页面按「没有头像」处理、页头显示首字母圆标
export const GET = async (request: Request, context: { params: Promise<{ userId: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)

    const { userId } = await context.params

    // size 只认 96 / 192 / 384，别的取值（或不带）按默认 96 处理
    const requested = Number(new URL(request.url).searchParams.get('size'))
    const size: AvatarSize = AVATAR_SIZES.includes(requested as AvatarSize) ? (requested as AvatarSize) : 96

    const user = await payload.findByID({ collection: 'users', id: userId, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)
    if (!user) return jsonError('用户不存在。', 404)
    const image = await loadAvatarBuffer(payload, user)
    if (!image) return jsonError('头像不存在。', 404)

    let buffer = image.buffer
    if (image.mimeType === 'image/webp' && size !== 384) {
      const sharp = await loadSharp()
      if (sharp) {
        // 正本已是方形：按目标尺寸缩到边上（fit: inside 不会变形），仍是 WebP
        const scaled = await sharp(buffer)
          .resize(size)
          .webp({ quality: 82 })
          .toBuffer()
          .catch(() => null)
        if (scaled) buffer = scaled
      }
    }

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': image.mimeType,
        'Cache-Control': 'private, max-age=300',
      },
    })
  } catch (error) {
    // 读取接口与别的路由一样经统一出口：意外错误（对象存储连不上这类）落接口错误记录并回追踪号
    return handleRouteError(error, undefined, request)
  }
}
