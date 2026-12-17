import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// RFC 6238 TOTP 双因素认证（零外部依赖，使用 Node 原生 crypto）：
// - Base32 (RFC 4648) 密钥编解码
// - 6 位 30 秒周期动态口令，允许 ±1 个时间片（±30 秒）时钟偏移
// - AES-256-GCM 加密存储密钥（密钥由 PAYLOAD_SECRET 经 SHA-256 派生）
// - 一次性备用恢复码（仅存 SHA-256 哈希，用过即销）

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export const encodeBase32 = (buf: Buffer): string => {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return out
}

export const decodeBase32 = (raw: string): Buffer => {
  const clean = raw.toUpperCase().replace(/[\s=-]+/g, '')
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx < 0) throw new Error('无效的 Base32 密钥字符')
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

export const generateTotpSecret = (byteLength = 20): string => encodeBase32(randomBytes(byteLength))

export const generateTotpCode = (secretBase32: string, timestampMs = Date.now(), periodSec = 30, digits = 6): string => {
  const key = decodeBase32(secretBase32)
  const counter = Math.floor(timestampMs / 1000 / periodSec)
  const counterBuf = Buffer.alloc(8)
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0)
  counterBuf.writeUInt32BE(counter >>> 0, 4)

  const hmac = createHmac('sha1', key).update(counterBuf).digest()
  const offset = hmac[hmac.length - 1]! & 0x0f
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff)
  const mod = 10 ** digits
  return String(binary % mod).padStart(digits, '0')
}

export const verifyTotpCode = (
  secretBase32: string,
  inputCode: string,
  options: { timestampMs?: number; window?: number; periodSec?: number } = {},
): boolean => {
  const code = inputCode.replace(/\s+/g, '')
  if (!/^\d{6}$/.test(code)) return false
  const now = options.timestampMs ?? Date.now()
  const window = options.window ?? 1
  const periodSec = options.periodSec ?? 30
  const codeBuf = Buffer.from(code, 'utf8')

  for (let delta = -window; delta <= window; delta += 1) {
    const candidate = generateTotpCode(secretBase32, now + delta * periodSec * 1000, periodSec)
    const candBuf = Buffer.from(candidate, 'utf8')
    if (candBuf.length === codeBuf.length && timingSafeEqual(candBuf, codeBuf)) {
      return true
    }
  }
  return false
}

export const buildOtpAuthUri = (input: { issuer: string; account: string; secret: string }): string => {
  const label = encodeURIComponent(`${input.issuer}:${input.account}`)
  const issuer = encodeURIComponent(input.issuer)
  return `otpauth://totp/${label}?secret=${input.secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`
}

const deriveEncryptionKey = (appSecret: string): Buffer =>
  createHash('sha256').update(`autobom-totp-v1:${appSecret}`, 'utf8').digest()

export const encryptTotpSecret = (plainSecret: string, appSecret: string): string => {
  const key = deriveEncryptionKey(appSecret)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plainSecret, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`
}

export const decryptTotpSecret = (ciphertext: string, appSecret: string): string => {
  const parts = ciphertext.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('无法解析加密的双因素密钥')
  const key = deriveEncryptionKey(appSecret)
  const iv = Buffer.from(parts[1]!, 'base64')
  const tag = Buffer.from(parts[2]!, 'base64')
  const data = Buffer.from(parts[3]!, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

export const normalizeBackupCode = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '')

export const hashBackupCode = (code: string): string =>
  createHash('sha256').update(`autobom-backup:${normalizeBackupCode(code)}`, 'utf8').digest('hex')

export const generateBackupCodes = (count = 8): { plainCodes: string[]; hashes: string[] } => {
  const plainCodes: string[] = []
  const hashes: string[] = []
  for (let i = 0; i < count; i += 1) {
    const raw = randomBytes(4).toString('hex').toUpperCase()
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`
    plainCodes.push(formatted)
    hashes.push(hashBackupCode(formatted))
  }
  return { plainCodes, hashes }
}

export const consumeBackupCodeHash = (hashes: string[], inputCode: string): { matched: boolean; remaining: string[] } => {
  const normalized = normalizeBackupCode(inputCode)
  if (normalized.length < 6) return { matched: false, remaining: hashes }
  const target = Buffer.from(hashBackupCode(normalized), 'utf8')
  const idx = hashes.findIndex((h) => {
    const b = Buffer.from(h, 'utf8')
    return b.length === target.length && timingSafeEqual(b, target)
  })
  if (idx < 0) return { matched: false, remaining: hashes }
  const remaining = hashes.filter((_, i) => i !== idx)
  return { matched: true, remaining }
}
