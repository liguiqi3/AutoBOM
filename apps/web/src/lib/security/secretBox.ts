import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

// 通用的小秘密加密盒（AES-256-GCM，密钥由应用秘密经 SHA-256 派生）：
// 库里只存密文（v1:iv:tag:data 的形状），明文只出现在「写入的那一次请求」与「读出使用的那一次」。
// 使用方：TOTP 的双因素密钥（lib/security/totp.ts，2026-12-19 起改引这里，行为不变）、
// 企业登录提供方的客户端秘密与 OAuth 1.0a 的 RSA 私钥（sso-providers 集合）。
// 不同用途用不同的派生前缀（purpose）：同一个应用秘密下各类秘密互不通用——
// 拿 A 类的密文当 B 类解会因认证标签对不上而失败，等于多一道走错门的闸

const deriveKey = (appSecret: string, purpose: string): Buffer =>
  createHash('sha256').update(`autobom-${purpose}:${appSecret}`, 'utf8').digest()

export const encryptSecret = (plaintext: string, appSecret: string, purpose = 'secret-v1'): string => {
  const key = deriveKey(appSecret, purpose)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`
}

// 解不开（密文被改、用错钥匙、用错用途）时抛错，由调用方决定按不可用处理——绝不回退成空串之类的假值
export const decryptSecret = (ciphertext: string, appSecret: string, purpose = 'secret-v1'): string => {
  const parts = ciphertext.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('无法解析加密的密文')
  const key = deriveKey(appSecret, purpose)
  const iv = Buffer.from(parts[1]!, 'base64')
  const tag = Buffer.from(parts[2]!, 'base64')
  const data = Buffer.from(parts[3]!, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}
