import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'
import { deleteObject, getObjectBuffer, isObjectMissingError, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { recordAudit } from '@/modules/platform'
import type { StoredFile, User } from '@/payload-types'

// 头像（资料这一轮）：登录人上传一张 PNG / JPEG / WebP，先读文件头认类型（不信扩展名），居中裁成方形，
// 对象存储里存一份 384×384 的 WebP 正本（stored-files 登记一条，来源类型 avatar）；96 / 192 / 384 三个尺寸
// 由读取接口（GET /api/account/avatar/[userId]?size=…）按请求参数现裁——sharp 在依赖里就裁，不在就原样回正本。
// 只存一份正本的理由：stored-files 一条记录对应一个对象、用户行只有一个指针（avatarStoredFile），存储对账与
// 「换头像清旧文件」都只对一条记录做；96 / 192 是同一正本的派生尺寸，另存两条记录会让指针与清理都对不齐。
// sharp 是 @payloadcms 必带的依赖（payload.config 顶层就引了它），动态引入只是留一条「包被裁掉」时的退路

export const AVATAR_SIZES = [96, 192, 384] as const
export type AvatarSize = (typeof AVATAR_SIZES)[number]
export const AVATAR_DEFAULT_SIZE: AvatarSize = 96

// 上传上限 512 KB（原始字节）。裁出来的正本只会更小。
// 这两句话在路由与服务里各用一次，写死成常量：i18n/apiMessages 按中文原文登记译文，措辞要两边一致
export const AVATAR_MAX_BYTES = 512 * 1024
export const AVATAR_SIZE_LIMIT_MESSAGE = '头像文件超过限制（512 KB）。'
export const AVATAR_TYPE_MESSAGE = '头像只支持 PNG、JPEG 或 WebP 图片。'

// 先读文件头认类型：扩展名与 Content-Type 都由调用方说了算，不认
export type DetectedImageType = { mime: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string }

export const detectImageType = (buffer: Buffer): DetectedImageType | null => {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mime: 'image/png', ext: 'png' }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' }
  }
  // RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' }
  }
  return null
}

type SharpLike = (input: Buffer) => {
  resize: (size: number) => { webp: (options?: { quality?: number }) => { toBuffer: () => Promise<Buffer> } }
}

// sharp 可用性只认得一次：动态引入，包不在（理论上不会）时回 null，读取接口就原样回正本
let sharpLoader: Promise<SharpLike | null> | null = null
export const loadSharp = async (): Promise<SharpLike | null> => {
  sharpLoader ??= import('sharp')
    .then((module) => {
      const sharp = module.default as unknown as SharpLike
      return sharp
    })
    .catch(() => null)
  return sharpLoader
}

// 头像的正本：384×384 的方形 WebP。对象 key 与文件名都带 avatar 前缀，方便在存储后台认出来
export const AVATAR_CANONICAL_SIZE = 384

export type AvatarStoreResult = { storedFile: StoredFile; avatarUpdatedAt: string }

// 存头像：裁方形 → 进对象存储 → 登记文件库记录。调用方（路由）负责把 user 行的
// avatarStoredFile / avatarUpdatedAt 写上，并清理旧的那一条（见 clearAvatarFile）。
// 这里的两个拒绝都是 4xx 的可读原因（带状态码的 Error，路由层按请求语言取词）
export const storeAvatar = async (
  payload: Payload,
  input: { userId: string; buffer: Buffer; originalFilename: string },
): Promise<AvatarStoreResult> => {
  const detected = detectImageType(input.buffer)
  if (!detected) throw Object.assign(new Error(AVATAR_TYPE_MESSAGE), { status: 422 })
  if (input.buffer.byteLength > AVATAR_MAX_BYTES) throw Object.assign(new Error(AVATAR_SIZE_LIMIT_MESSAGE), { status: 413 })

  const sharp = await loadSharp()
  // 有 sharp：居中裁成方形、缩到 384、出 WebP。没有：只校验，原始字节原样进对象存储（扩展名认文件头认出来的那种）
  const canonical =
    sharp !== null
      ? await sharp(input.buffer).resize(AVATAR_CANONICAL_SIZE).webp({ quality: 82 }).toBuffer().catch(() => null)
      : null
  const buffer = canonical ?? input.buffer
  const ext = canonical ? 'webp' : detected.ext
  const mime = canonical ? 'image/webp' : detected.mime
  const filename = `avatar-${input.userId}.${ext}`

  const stored = await putObject({
    type: 'avatar',
    originalFilename: filename,
    buffer,
    contentType: mime,
  })
  const storedFile = await ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    originalFilename: filename,
    mimeType: mime,
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    uploadedBy: input.userId,
    sourceType: 'avatar',
  })
  return { storedFile, avatarUpdatedAt: new Date().toISOString() }
}

// 清掉一条头像文件：先删文件库记录（stored-files 的删除有「还有谁在用」的核对，先解除用户行上的指针再删），
// 再删对象存储里的对象。对象已经不在了不算失败（对象可能先被维护回收）
export const deleteAvatarFile = async (payload: Payload, fileId: string): Promise<void> => {
  const doc = await payload.findByID({ collection: 'stored-files', id: fileId, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)
  if (!doc) return
  await payload.delete({ collection: 'stored-files', id: fileId, overrideAccess: true }).catch(() => null)
  await deleteObject(doc.bucket, doc.storageKey).catch((error: unknown) => {
    if (!isObjectMissingError(error)) payload.logger?.warn({ err: error }, '删除旧头像对象失败')
  })
}

// 用户行上的头像指针（读出来的可能是 ID 或带 id 的对象）
export const avatarFileIdOf = (user: Pick<User, 'avatarStoredFile'>): string | null => {
  const value = user.avatarStoredFile
  if (value === null || value === undefined || value === '') return null
  return String(typeof value === 'object' ? (value as { id: unknown }).id : value)
}

// 写头像指针（上传后指到新文件、删除时清空）：只改这两列、不走 payload.update——users 是 auth 集合，
// payload.update 会把操作开始读到的整行（含会话列表）写回，另一台设备在这段窗口里登录，
// 刚写进去的会话就被旧快照冲掉（见 notificationLocale.ts 与 services/security.ts 的同款写法）。
// 集合钩子的审计挂在 payload.update 上，直写 SQL 后在这里补一条（与 update_profile 同风格的可检索动作）
export const updateAvatarPointer = async (
  payload: Payload,
  input: { userId: string; fileId: string | null; avatarUpdatedAt: string | null },
): Promise<void> => {
  await getDbPool().query(
    'UPDATE users SET avatar_stored_file_id = $2, avatar_updated_at = $3, updated_at = now() WHERE id = $1',
    [input.userId, input.fileId, input.avatarUpdatedAt],
  )
  await recordAudit(payload, {
    actor: input.userId,
    module: 'security',
    action: 'update_avatar',
    targetType: 'users',
    targetId: input.userId,
    afterData: { avatarStoredFile: input.fileId },
    meta: { auth: true },
  })
}

// 读取头像的正本字节：先按用户行上的指针取文件库记录，再从对象存储读。对象不在了回 null（调用方回 404）
export const loadAvatarBuffer = async (payload: Payload, user: Pick<User, 'avatarStoredFile'>): Promise<{ buffer: Buffer; mimeType: string } | null> => {
  const fileId = avatarFileIdOf(user)
  if (!fileId) return null
  const doc = await payload.findByID({ collection: 'stored-files', id: fileId, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)
  if (!doc) return null
  try {
    const buffer = await getObjectBuffer(doc.bucket, doc.storageKey)
    return { buffer, mimeType: doc.mimeType || 'image/webp' }
  } catch (error) {
    if (isObjectMissingError(error)) return null
    throw error
  }
}
