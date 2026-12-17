import crypto from 'node:crypto'
import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'
import { clearTimedCounter, incrementTimedCounter, peekTimedCounter } from '@/lib/security/rateLimit'

// 登录不透露「这个邮箱有没有注册」（2026-12-06 起）。
// Payload 的登录锁定记在账号上（users.login_attempts / lock_until），没有账号就没有记录：此前注册了的账号连续输错 5 次回 429，
// 没注册的邮箱一直回 401，从状态码上就看得出邮箱有没有注册。Payload 找不到账号时也不做口令哈希，回得快得多
// （本机实测，12 次的中位数：没注册的邮箱约 6 毫秒就回，注册了的账号约 104 毫秒；拉平之后两边都在 100 毫秒上下）。
// 这里给没有注册的邮箱补一份与 Payload 同口径的状态（记在限流存储里，不建账号）：
// - 失败次数累计，达到 maxLoginAttempts 的那一次失败起锁 lockTime；锁定期间的尝试不计数、不延长；锁定过期之后计数重来
// - 与 Payload 的一处差别：失败次数只保留 UNKNOWN_IDENTIFIER_FAILURE_TTL_SEC（Payload 的累计没有期限）——
//   没有期限的话，任何人都能用不存在的邮箱把存储撑大

// 失败次数保留多久。隔开超过这么久的前几次失败不计入：要利用这一点，每试探一个邮箱得花上几天
export const UNKNOWN_IDENTIFIER_FAILURE_TTL_SEC = 24 * 60 * 60

// 口令哈希的参数与 Payload 的现行口径相同（PBKDF2-SHA256，密钥长度 32，迭代数取自配置）。盐是固定的：这里不比对，只花掉同样的时间
const DUMMY_SALT = 'autobom-login-timing-equalizer'
const PASSWORD_HASH_KEY_LENGTH = 32

// 键里不放邮箱本身：放它的摘要
const keyOf = (kind: 'fail' | 'lock', identifier: string) =>
  `auth:login-unknown:${kind}:${crypto.createHash('sha256').update(identifier.trim().toLowerCase()).digest('hex')}`

const lockTimeMs = (payload: Payload) => Number(payload.collections.users.config.auth.lockTime)
const maxLoginAttempts = (payload: Payload) => Number(payload.collections.users.config.auth.maxLoginAttempts)

// 锁着时的状态：还要等多少秒。没锁返回 null——与登录接口对账号的锁定检查是同一个形状，接口里不必再分两种情况判断
export type LoginLockState = { retryAfterSec: number }

const lockStateOf = (remainingMs: number, lockMs: number): LoginLockState | null =>
  remainingMs > 0 ? { retryAfterSec: Math.max(1, Math.ceil(Math.min(remainingMs, lockMs) / 1000)) } : null

// 这个邮箱现在是不是被锁着。登录接口对账号的锁定检查与它走同一个出口、回同一份文案
export const unknownIdentifierLock = async (payload: Payload, identifier: string): Promise<LoginLockState | null> => {
  const state = await peekTimedCounter(keyOf('lock', identifier))
  return state ? lockStateOf(state.remainingMs, lockTimeMs(payload)) : null
}

// 记一次失败，返回记完之后是不是锁着。达到上限的那一次失败本身照旧由接口回密码错误（Payload 对账号也是这样）
export const noteUnknownIdentifierFailure = async (payload: Payload, identifier: string): Promise<LoginLockState | null> => {
  const attempts = maxLoginAttempts(payload)
  const lockMs = lockTimeMs(payload)
  if (!(attempts > 0) || !(lockMs > 0)) return null
  const failKey = keyOf('fail', identifier)
  const failures = await incrementTimedCounter({ key: failKey, ttlSec: UNKNOWN_IDENTIFIER_FAILURE_TTL_SEC })
  // 没记上（进程内的表满了）：不锁，这一次照常回密码错误
  if (!failures || failures.count < attempts) return null
  // 达到上限：先清失败次数（锁定过期之后重来，与 Payload 相同），再从这一刻起锁
  await clearTimedCounter(failKey)
  const lock = await incrementTimedCounter({ key: keyOf('lock', identifier), ttlSec: Math.ceil(lockMs / 1000) })
  return lock ? lockStateOf(lock.remainingMs, lockMs) : null
}

// 清掉 Payload 记在账号上的登录锁定与失败次数。只给公开的试用账号用（见登录接口）；不入审计——
// 它是某一次登录尝试的附带动作，那一次尝试本身会记登录审计。
// 只改这两列，不能走 payload.update：它会把这个账号在操作开始时读到的会话列表整表写回。公开的试用账号人人共用，
// 这份旧快照会把同时在进行的另一次登录刚写进去的会话冲掉（见 loginTurn.ts）
export const clearLoginLock = async (userId: string): Promise<void> => {
  await getDbPool().query('UPDATE users SET lock_until = NULL, login_attempts = 0 WHERE id = $1', [userId])
}

// Payload 找不到账号时直接拒绝、不做口令哈希；这里按同一个迭代数做一遍，让两种情况的耗时接近
export const burnPasswordHashWork = (payload: Payload, password: string): Promise<void> =>
  new Promise((resolve) => {
    crypto.pbkdf2(password, DUMMY_SALT, Number(payload.config.auth.passwordHashIterations), PASSWORD_HASH_KEY_LENGTH, 'sha256', () => resolve())
  })
