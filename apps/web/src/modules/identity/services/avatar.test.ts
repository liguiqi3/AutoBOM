import { describe, expect, it, vi } from 'vitest'

import { avatarUrlOf } from '@/lib/auth/session'

import { avatarFileIdOf, detectImageType, storeAvatar, updateAvatarPointer, AVATAR_MAX_BYTES, AVATAR_SIZES } from './avatar'

// storeAvatar 的入库路径：对象存储与文件库记录换成本地替身，sharp 用与真库同形的链式替身（webp() 返回的是可链对象、
// 要调 toBuffer() 才出字节——之前的类型写成 Promise，运行时一调 .catch 就抛 TypeError，这里把它钉住）
const storageMocks = vi.hoisted(() => ({ putObject: vi.fn(), storedFile: vi.fn() }))
vi.mock('@/lib/storage/objectStorage', () => ({
  putObject: storageMocks.putObject,
  deleteObject: vi.fn(async () => undefined),
  getObjectBuffer: vi.fn(async () => Buffer.alloc(0)),
  isObjectMissingError: () => false,
}))
vi.mock('@/lib/storage/storedFiles', () => ({ ensureStoredFileRecord: storageMocks.storedFile }))
vi.mock('sharp', () => ({
  default: () => ({
    resize: () => ({
      webp: () => ({
        toBuffer: async () => Buffer.from('webp-bytes'),
      }),
    }),
  }),
}))

// updateAvatarPointer 只写库、不碰 payload.update（users 是 auth 集合，整行写回会冲掉并发登录写进的会话列表）：db 连接与审计都换成本地替身
const queries: Array<{ text: string; values: unknown[] }> = []
const audits: Array<Record<string, unknown>> = []
vi.mock('@/lib/db/pool', () => ({
  getDbPool: () => ({
    query: vi.fn(async (text: string, values: unknown[]) => {
      queries.push({ text, values })
      return { rowCount: 1 }
    }),
  }),
}))
vi.mock('@/modules/platform', () => ({
  recordAudit: vi.fn(async (payload: unknown, input: Record<string, unknown>) => {
    audits.push(input)
    return true
  }),
}))
const payloadStub = { logger: undefined } as never

// 头像（资料这一轮）：先读文件头认类型（不信扩展名与 Content-Type），地址上的版本号，指针字段的整理
describe('头像的文件头认类型', () => {
  it('PNG：8 字节魔数 89 50 4E 47', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)])
    expect(detectImageType(png)).toEqual({ mime: 'image/png', ext: 'png' })
  })

  it('JPEG：FF D8 FF 开头', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)])
    expect(detectImageType(jpeg)).toEqual({ mime: 'image/jpeg', ext: 'jpg' })
  })

  it('WebP：RIFF....WEBP', () => {
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0x00, 0x00, 0x00]), Buffer.from('WEBPVP8 '), Buffer.alloc(48)])
    expect(detectImageType(webp)).toEqual({ mime: 'image/webp', ext: 'webp' })
  })

  it('只改了扩展名或 Content-Type 骗不过文件头：认不出的都回 null', () => {
    // GIF 伪装成 .png 的文件、文本、空文件、太短的字节
    const gifAsPng = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64)])
    expect(detectImageType(gifAsPng)).toBeNull()
    expect(detectImageType(Buffer.from('<html>不是图片</html>'))).toBeNull()
    expect(detectImageType(Buffer.alloc(0))).toBeNull()
    expect(detectImageType(Buffer.from([0x89, 0x50]))).toBeNull()
  })

  it('尺寸常量与请求参数口径', () => {
    expect(AVATAR_SIZES).toEqual([96, 192, 384])
    expect(AVATAR_MAX_BYTES).toBe(512 * 1024)
  })
})

describe('头像入库（storeAvatar）走 sharp 的 toBuffer()', () => {
  it('合法 PNG 经 sharp 裁成 WebP 正本入库（webp() 返回可链对象，必须调 toBuffer() 才拿到字节）', async () => {
    storageMocks.putObject.mockReset()
    storageMocks.storedFile.mockReset()
    storageMocks.putObject.mockResolvedValue({ storageKey: 'avatar/u-1.webp', filename: 'avatar-u-1.webp', size: 10, sha256: 's', bucket: 'local' } as never)
    storageMocks.storedFile.mockResolvedValue({ id: 'sf-1' } as never)
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)])
    const result = await storeAvatar(payloadStub, { userId: 'u-1', buffer: png, originalFilename: 'x.png' })
    expect(storageMocks.putObject).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'avatar',
        contentType: 'image/webp',
        originalFilename: 'avatar-u-1.webp',
        buffer: Buffer.from('webp-bytes'),
      }),
    )
    expect(storageMocks.storedFile).toHaveBeenCalledWith(payloadStub, expect.objectContaining({ sourceType: 'avatar', mimeType: 'image/webp' }))
    expect(result.storedFile).toEqual({ id: 'sf-1' })
  })
})

describe('头像地址与指针的整理', () => {
  it('有 avatarUpdatedAt 才有地址；地址带用户 ID、size 与版本号', () => {
    expect(avatarUrlOf({ id: 'abc', avatarUpdatedAt: null })).toBeNull()
    expect(avatarUrlOf({ id: 'abc', avatarUpdatedAt: undefined })).toBeNull()
    const url = avatarUrlOf({ id: 'u-1', avatarUpdatedAt: '2026-12-19T00:00:00.000Z' })
    expect(url).toBe(`/api/account/avatar/u-1?size=96&v=${new Date('2026-12-19T00:00:00.000Z').getTime().toString(36)}`)
    // 换头像之后（avatarUpdatedAt 变了）地址就变：缓存立即失效
    const other = avatarUrlOf({ id: 'u-1', avatarUpdatedAt: '2026-12-20T00:00:00.000Z' }, 192)
    expect(other).not.toBe(url)
    expect(other).toContain('size=192')
  })

  it('指针字段可能是 ID 或展开后的对象：统一整理成 ID', () => {
    expect(avatarFileIdOf({ avatarStoredFile: 'f-1' })).toBe('f-1')
    expect(avatarFileIdOf({ avatarStoredFile: { id: 'f-2' } as never })).toBe('f-2')
    expect(avatarFileIdOf({ avatarStoredFile: null })).toBeNull()
    expect(avatarFileIdOf({ avatarStoredFile: '' })).toBeNull()
    expect(avatarFileIdOf({})).toBeNull()
  })
})

describe('头像指针的写入（updateAvatarPointer）', () => {
  it('上传：一条 UPDATE 只写指针两列（不碰会话列表等其它列），并补一条 update_avatar 审计', async () => {
    queries.length = 0
    audits.length = 0
    await updateAvatarPointer(payloadStub, { userId: 'u-1', fileId: 'file-9', avatarUpdatedAt: '2026-12-19T01:00:00.000Z' })
    expect(queries).toHaveLength(1)
    expect(queries[0].text).toContain('UPDATE users SET avatar_stored_file_id = $2, avatar_updated_at = $3')
    expect(queries[0].values).toEqual(['u-1', 'file-9', '2026-12-19T01:00:00.000Z'])
    expect(audits).toEqual([
      expect.objectContaining({ actor: 'u-1', module: 'security', action: 'update_avatar', targetType: 'users', targetId: 'u-1', afterData: { avatarStoredFile: 'file-9' } }),
    ])
  })

  it('删除：指针两列写 null（fileId 与时间都清空），审计记空指针', async () => {
    queries.length = 0
    audits.length = 0
    await updateAvatarPointer(payloadStub, { userId: 'u-1', fileId: null, avatarUpdatedAt: null })
    expect(queries[0].values).toEqual(['u-1', null, null])
    expect(audits[0]).toMatchObject({ action: 'update_avatar', afterData: { avatarStoredFile: null } })
  })
})
