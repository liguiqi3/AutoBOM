import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
}))

vi.mock('./pool', () => ({
  getDbPool: () => ({
    connect: async () => ({ query: state.query, release: state.release }),
  }),
}))

import { tryWithAdvisoryLock } from './advisoryLock'

describe('tryWithAdvisoryLock（试取会话级咨询锁，多 Worker 定时轮用）', () => {
  beforeEach(() => {
    state.query.mockReset()
    state.release.mockReset()
  })

  it('拿到锁才执行 work，做完释放锁与连接', async () => {
    state.query.mockImplementation(async (text: string) => (text.includes('pg_try_advisory_lock') ? { rows: [{ locked: true }] } : { rows: [] }))
    const work = vi.fn(async () => 'done')
    const busy = vi.fn(() => 'busy')
    await expect(tryWithAdvisoryLock(11, 'key', work, busy)).resolves.toBe('done')
    expect(work).toHaveBeenCalledTimes(1)
    expect(busy).not.toHaveBeenCalled()
    expect(state.query.mock.calls[0]).toEqual(['SELECT pg_try_advisory_lock($1::int, hashtext($2::text)) AS locked', [11, 'key']])
    expect(state.query.mock.calls[1]).toEqual(['SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [11, 'key']])
    expect(state.release).toHaveBeenCalledTimes(1)
  })

  it('拿不到锁立刻返回 whenBusy 的结果，不执行 work、不释放别人的锁，连接照常还回池子', async () => {
    state.query.mockImplementation(async () => ({ rows: [{ locked: false }] }))
    const work = vi.fn(async () => 'done')
    const busy = vi.fn(() => 'busy')
    await expect(tryWithAdvisoryLock(11, 'key', work, busy)).resolves.toBe('busy')
    expect(work).not.toHaveBeenCalled()
    expect(busy).toHaveBeenCalledTimes(1)
    expect(state.query).toHaveBeenCalledTimes(1)
    expect(state.release).toHaveBeenCalledTimes(1)
  })

  it('work 抛错时也释放锁与连接（错误原样抛出）', async () => {
    state.query.mockImplementation(async (text: string) => (text.includes('pg_try_advisory_lock') ? { rows: [{ locked: true }] } : { rows: [] }))
    await expect(
      tryWithAdvisoryLock(
        11,
        'key',
        async () => {
          throw new Error('boom')
        },
        () => 'busy',
      ),
    ).rejects.toThrow('boom')
    expect(state.query.mock.calls.some(([text]) => String(text).includes('pg_advisory_unlock'))).toBe(true)
    expect(state.release).toHaveBeenCalledTimes(1)
  })
})
