import { APIError } from 'payload'

import { getDbPool } from './pool'

// 数据库级 BOM 后台任务互斥锁（平台蓝图 3.6 / N6-01）：
// 使用 PostgreSQL 会话级咨询锁 pg_try_advisory_lock(classid, hashtext(bomFileId))。
// - 跨进程、跨容器在数据库层保证同一份 BOM 不会被两个后台任务（重跑匹配 / 导出 / 回滚）同时改写；
// - 进程异常退出断开连接时 PostgreSQL 自动释放锁，不会留下需要人工清理的僵尸锁记录。

export const BOM_LOCK_CLASS_ID = 1094864717 // 'ABOM'
export const BOM_JOB_BUSY_MESSAGE = '这份 BOM 正在执行另一个后台任务，请稍后再试。'

export type BomLockOptions = {
  // 获取不到锁时最长等待毫秒数；默认 0（立即报 409 冲突）
  waitMs?: number
  // 轮询间隔（毫秒）
  pollMs?: number
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export const withBomJobLock = async <T>(
  bomFileId: string,
  options: BomLockOptions,
  work: () => Promise<T>,
): Promise<T> => {
  const cleanId = bomFileId.trim()
  if (!cleanId) return work()

  const waitMs = Math.max(0, options.waitMs ?? 0)
  const pollMs = Math.max(25, options.pollMs ?? 150)
  const deadline = Date.now() + waitMs
  const client = await getDbPool().connect()
  let acquired = false

  try {
    while (true) {
      const { rows } = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1::int, hashtext($2::text)) AS locked',
        [BOM_LOCK_CLASS_ID, cleanId],
      )
      if (rows[0]?.locked) {
        acquired = true
        break
      }
      if (Date.now() >= deadline) {
        throw new APIError(BOM_JOB_BUSY_MESSAGE, 409)
      }
      await sleep(Math.min(pollMs, Math.max(10, deadline - Date.now())))
    }
    return await work()
  } finally {
    if (acquired) {
      await client
        .query('SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [BOM_LOCK_CLASS_ID, cleanId])
        .catch(() => undefined)
    }
    client.release()
  }
}

// 探查某份 BOM 当前是否被另一个连接持有任务互斥锁（绝不阻塞）
export const isBomJobLocked = async (bomFileId: string): Promise<boolean> => {
  const cleanId = bomFileId.trim()
  if (!cleanId) return false
  const client = await getDbPool().connect()
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1::int, hashtext($2::text)) AS locked',
      [BOM_LOCK_CLASS_ID, cleanId],
    )
    if (rows[0]?.locked) {
      await client
        .query('SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [BOM_LOCK_CLASS_ID, cleanId])
        .catch(() => undefined)
      return false
    }
    return true
  } finally {
    client.release()
  }
}

// 当前数据库里处于活跃状态的 BOM 任务互斥锁数量（给系统诊断用）
export const countActiveBomLocks = async (): Promise<number> => {
  const { rows } = await getDbPool().query<{ n: number }>(
    "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted = true AND classid = $1::oid",
    [BOM_LOCK_CLASS_ID],
  )
  return Number(rows[0]?.n || 0)
}
