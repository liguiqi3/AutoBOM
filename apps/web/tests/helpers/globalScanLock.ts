import type { PoolClient } from 'pg'

import { getDbPool } from '@/lib/db/pool'

// 跑「全库扫描」类任务的集成用例文件之间互斥（2026-12-15 在全量模拟里实测到一次）。
// 成因：复核提醒扫的是全库。notifications 与 notificationLocaleMail 两个文件各自把时钟拨到不同的模拟时刻
// （2026-12-01 与 2026-12-21），并行时对方的扫描会替这一边的 BOM 发提醒、改掉「上次提醒时间」，
// 这一边再断言「每天只多发一条」就多出来了（期望 2、实际 3）。
// 做法：整个文件从 beforeAll 到 afterAll 持有同一把会话级咨询锁，用到全库扫描的文件排队执行；
// 用例进程异常退出时连接断开，锁跟着释放，不会把后面的文件一直挡住
export const GLOBAL_SCAN_LOCK_ID = 2026121501

let holder: PoolClient | null = null

export const acquireGlobalScanLock = async (): Promise<void> => {
  holder = await getDbPool().connect()
  await holder.query('SELECT pg_advisory_lock($1)', [GLOBAL_SCAN_LOCK_ID])
}

export const releaseGlobalScanLock = async (): Promise<void> => {
  const client = holder
  holder = null
  if (!client) return
  try {
    await client.query('SELECT pg_advisory_unlock($1)', [GLOBAL_SCAN_LOCK_ID])
  } finally {
    client.release()
  }
}
