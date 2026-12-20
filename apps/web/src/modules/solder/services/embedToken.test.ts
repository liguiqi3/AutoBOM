import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import {
  SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC,
  SOLDER_EMBED_TOKEN_MAX_TTL_SEC,
  clampEmbedTtlSec,
  embedUrlOf,
  issueEmbedToken,
  verifyEmbedToken,
} from './embedToken'

// 嵌入令牌的离线用例：不连数据库，只验证签名、绑定与到期这几条凭据口径
describe('焊接嵌入令牌', () => {
  const secret = 'unit-test-secret-for-solder-embed'
  const boardId = '123e4567-e89b-12d3-a456-426614174000'
  const otherBoardId = '123e4567-e89b-12d3-a456-426614174001'

  it('签发与校验：同一块板子放行，回签发的账号', () => {
    const token = issueEmbedToken(secret, boardId, 'account-1')
    expect(verifyEmbedToken(secret, token, boardId)).toEqual({ accountId: 'account-1' })
    expect(verifyEmbedToken(secret, token, boardId, Date.now() + 1000)).toEqual({ accountId: 'account-1' })
  })

  it('绑定板子：拿一块板子的令牌去看另一块回 null', () => {
    const token = issueEmbedToken(secret, boardId, 'account-1')
    expect(verifyEmbedToken(secret, token, otherBoardId)).toBeNull()
  })

  it('有效期：过期回 null；签发时给多少生效多少', () => {
    const shortToken = issueEmbedToken(secret, boardId, 'account-1', 60, Date.now())
    expect(verifyEmbedToken(secret, shortToken, boardId, Date.now() + 61_000)).toBeNull()
    // 默认 12 小时：一个多小时之后还有效
    const defaultToken = issueEmbedToken(secret, boardId, 'account-1')
    expect(verifyEmbedToken(secret, defaultToken, boardId, Date.now() + 2 * 60 * 60 * 1000)).not.toBeNull()
    // 7 天之后过期
    expect(verifyEmbedToken(secret, defaultToken, boardId, Date.now() + SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC * 1000 + 1000)).toBeNull()
  })

  it('上限与默认：超过 7 天按 7 天算，不成规矩的值按默认 12 小时', () => {
    expect(clampEmbedTtlSec(SOLDER_EMBED_TOKEN_MAX_TTL_SEC + 3600)).toBe(SOLDER_EMBED_TOKEN_MAX_TTL_SEC)
    expect(clampEmbedTtlSec(3600)).toBe(3600)
    expect(clampEmbedTtlSec(0)).toBe(SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC)
    expect(clampEmbedTtlSec(-5)).toBe(SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC)
    expect(clampEmbedTtlSec('abc')).toBe(SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC)
    expect(clampEmbedTtlSec(undefined)).toBe(SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC)
  })

  it('别的 secret、篡改过的正文、缺格式的串都回 null', () => {
    const token = issueEmbedToken(secret, boardId, 'account-1')
    expect(verifyEmbedToken('another-secret', token, boardId)).toBeNull()
    // 同一用途下换 secret 签的验不过（签名密钥由用途先派生一层，口径与 pending2fa 相同）
    expect(verifyEmbedToken(secret, `${token.slice(0, -3)}aaa`, boardId)).toBeNull()
    const [body] = token.split('.')
    const forged = `${Buffer.from(JSON.stringify({ bid: otherBoardId, uid: 'account-1', exp: 9999999999 })).toString('base64url')}.${token.split('.')[1]}`
    expect(forged.split('.')[0]).not.toBe(body)
    expect(verifyEmbedToken(secret, forged, otherBoardId)).toBeNull()
    expect(verifyEmbedToken(secret, 'not-a-token', boardId)).toBeNull()
    expect(verifyEmbedToken(secret, '', boardId)).toBeNull()
    expect(verifyEmbedToken(secret, `${'a'.repeat(1100)}.${'b'.repeat(100)}`, boardId)).toBeNull()
    expect(verifyEmbedToken(secret, 123, boardId)).toBeNull()
    expect(verifyEmbedToken(secret, `${body}.`, boardId)).toBeNull()
    expect(verifyEmbedToken(secret, `${body}.x.y`, boardId)).toBeNull()
  })

  it('签名密钥按用途派生：同样的 secret 签不出 pending2fa 的凭据', () => {
    // pending2fa 的 PURPOSE 不同：即使两个用途共用同一个应用 secret，令牌也不能互相顶用（这里只验本用途的签名串解不开别用途的期望值）
    const token = issueEmbedToken(secret, boardId, 'account-1')
    const body = token.split('.')[0]
    const otherPurposeSignature = createHmac('sha256', createHmac('sha256', 'autobom:sms-login-2fa:v1').update(secret).digest()).update(body).digest('base64url')
    expect(verifyEmbedToken(secret, `${body}.${otherPurposeSignature}`, boardId)).toBeNull()
  })

  it('默认 12 小时、最长 7 天；签名用的是这一用途的密钥（定值）', () => {
    // 常量是凭据口径的一部分：改了默认或上限就是改了令牌的有效期
    expect(SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC).toBe(12 * 60 * 60)
    expect(SOLDER_EMBED_TOKEN_MAX_TTL_SEC).toBe(7 * 24 * 60 * 60)
    const now = 1_700_000_000_000
    const token = issueEmbedToken(secret, boardId, 'account-1', undefined, now)
    const [body, signature] = token.split('.')
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { exp: number }
    expect(claims.exp).toBe(Math.floor(now / 1000) + 12 * 60 * 60)
    // 签名密钥的用途写死在用例里：改了用途、换了派生方式都签不出这一串
    const expected = createHmac('sha256', createHmac('sha256', 'autobom:solder-embed:v1').update(secret).digest()).update(body).digest('base64url')
    expect(signature).toBe(expected)
  })

  it('嵌入页地址：令牌进查询串，板子 ID 原样编码', () => {
    const url = embedUrlOf(boardId, 'tok-value')
    expect(url).toBe(`/embed/solder/${boardId}?token=tok-value`)
    expect(embedUrlOf('a/b c', 't/1')).toBe('/embed/solder/a%2Fb%20c?token=t%2F1')
  })
})
