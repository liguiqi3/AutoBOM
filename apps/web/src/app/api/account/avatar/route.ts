import { headers as getHeaders } from 'next/headers'

import { avatarUrlOf } from '@/lib/auth/session'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import {
  avatarFileIdOf,
  deleteAvatarFile,
  detectImageType,
  storeAvatar,
  updateAvatarPointer,
  AVATAR_MAX_BYTES,
  AVATAR_SIZE_LIMIT_MESSAGE,
  AVATAR_TYPE_MESSAGE,
} from '@/modules/identity'

export const runtime = 'nodejs'

// 登录态的判定与别的账号接口一致：Payload 的 auth（会话 cookie），没登录回 401
const currentUserId = async (): Promise<string | null> => {
  const payload = await getPayloadClient()
  const auth = await payload.auth({ headers: await getHeaders() })
  return auth.user ? String(auth.user.id) : null
}

// 头像接口（资料这一轮）。上传 POST /api/account/avatar：multipart 的 file 字段，PNG / JPEG / WebP、原始字节至多 512 KB；
// 先读文件头认类型（不信扩展名与 Content-Type），有 sharp 就居中裁成方形、出 384×384 的 WebP 正本进对象存储
// （stored-files 登记一条，来源类型 avatar），用户行记指针（avatarStoredFile + avatarUpdatedAt）。
// 换头像：旧的文件按 ID 清掉（文件库记录先解除指针再删，对象随后删）——头像是个人偏好不是业务历史，留着只会在文件库里积垃圾。
// 删除 DELETE /api/account/avatar：指针清空、文件删掉；没有头像时也回成功（幂等，页面上的「删除」按了两次也不报错）。
// 指针的写入与审计都在 identity 模块的 updateAvatarPointer 里（只改那两列，不走 payload.update，理由见服务内的注释）
export const POST = async (request: Request) => {
  try {
    const userId = await currentUserId()
    if (!userId) return jsonError('请先登录。', 401)
    const payload = await getPayloadClient()

    const formData = await request.formData().catch(() => null)
    const file = formData?.get('file')
    if (!(file instanceof File)) return jsonError('请选择头像图片文件。', 422)
    if (file.size <= 0) return jsonError('上传文件为空。', 422)
    if (file.size > AVATAR_MAX_BYTES) return jsonError(AVATAR_SIZE_LIMIT_MESSAGE, 413)

    const buffer = Buffer.from(await file.arrayBuffer())
    if (!detectImageType(buffer)) return jsonError(AVATAR_TYPE_MESSAGE, 422)

    // 先存新的（对象 + 文件库记录），再改指针，最后清旧的：中途失败留下的是一条没人指向的新记录，
    // 存储对账看得到它（记录与对象都在），不会当孤儿回收；旧文件下一次换头像时还会再试清理
    const stored = await storeAvatar(payload, { userId, buffer, originalFilename: file.name || 'avatar' })
    const current = await payload.findByID({ collection: 'users', id: userId, depth: 0, overrideAccess: true })
    const previousFileId = avatarFileIdOf(current)
    const nextFileId = String(stored.storedFile.id)
    await updateAvatarPointer(payload, { userId, fileId: nextFileId, avatarUpdatedAt: stored.avatarUpdatedAt })
    if (previousFileId && previousFileId !== nextFileId) await deleteAvatarFile(payload, previousFileId)

    return jsonOk({ avatarUrl: avatarUrlOf({ id: userId, avatarUpdatedAt: stored.avatarUpdatedAt }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (request: Request) => {
  try {
    const userId = await currentUserId()
    if (!userId) return jsonError('请先登录。', 401)
    const payload = await getPayloadClient()

    const current = await payload.findByID({ collection: 'users', id: userId, depth: 0, overrideAccess: true })
    const fileId = avatarFileIdOf(current)
    await updateAvatarPointer(payload, { userId, fileId: null, avatarUpdatedAt: null })
    if (fileId) await deleteAvatarFile(payload, fileId)
    return jsonOk({ removed: Boolean(fileId) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
