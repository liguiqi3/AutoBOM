import type { Payload, PayloadRequest } from 'payload'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { lockInTransaction } from './advisoryLock'

const payloadWithSessions = (sessions: Record<string, { db?: unknown } | undefined> | undefined) =>
  ({ db: { sessions } }) as unknown as Payload

const reqWith = (transactionID: unknown) => ({ transactionID }) as PayloadRequest

describe('lockInTransaction（事务级咨询锁）', () => {
  it('取在请求的事务上：在适配器登记的那个事务所在的连接上执行事务级咨询锁的语句，类号与键作参数', async () => {
    const query = vi.fn(async (_text: string, _values?: unknown[]) => ({ rows: [] }))
    const payload = payloadWithSessions({ 'tx-1': { db: { session: { client: { query } } } } })
    await expect(lockInTransaction(payload, reqWith(Promise.resolve('tx-1')), 1094864720, 'graph')).resolves.toBe(true)
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]?.[0]).toBe('SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))')
    expect(query.mock.calls[0]?.[1]).toEqual([1094864720, 'graph'])
  })

  it('请求没有事务时不取锁，也不去碰适配器', async () => {
    const query = vi.fn()
    const payload = payloadWithSessions({ 'tx-2': { db: { session: { client: { query } } } } })
    await expect(lockInTransaction(payload, {} as PayloadRequest, 1, 'k')).resolves.toBe(false)
    await expect(lockInTransaction(payload, reqWith(undefined), 1, 'k')).resolves.toBe(false)
    expect(query).not.toHaveBeenCalled()
  })

  it('适配器登记的事务上找不到连接（结构变了）时不取锁：没有 sessions、没有这一项、没有数据库对象、没有连接、连接上没有 query', async () => {
    const query = vi.fn()
    const cases: Payload[] = [
      { db: {} } as unknown as Payload,
      payloadWithSessions(undefined),
      payloadWithSessions({}),
      payloadWithSessions({ 'tx-3': {} }),
      payloadWithSessions({ 'tx-3': { db: {} } }),
      payloadWithSessions({ 'tx-3': { db: { session: {} } } }),
      payloadWithSessions({ 'tx-3': { db: { session: { client: {} } } } }),
    ]
    for (const payload of cases) await expect(lockInTransaction(payload, reqWith('tx-3'), 1, 'k')).resolves.toBe(false)
    // 连接在、但 query 不是函数
    await expect(
      lockInTransaction(payloadWithSessions({ 'tx-3': { db: { session: { client: { query: 'nope' } } } } }), reqWith('tx-3'), 1, 'k'),
    ).resolves.toBe(false)
    expect(query).not.toHaveBeenCalled()
  })

  it('会话级与事务级是同一把锁：两条语句用同一种键（类号与文本的哈希）', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'src/lib/db/advisoryLock.ts'), 'utf8')
    expect(source).toContain('SELECT pg_advisory_lock($1::int, hashtext($2::text))')
    expect(source).toContain('SELECT pg_advisory_unlock($1::int, hashtext($2::text))')
    expect(source).toContain('SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))')
    expect(source.match(/\(\$1::int, hashtext\(\$2::text\)\)/g)).toHaveLength(5)
  })
})
