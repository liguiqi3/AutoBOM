import type { Payload, PayloadRequest } from 'payload'

import { getDbPool } from './pool'
import { transactionClientOf } from './transactionClient'

// 会话级咨询锁：同一个键在同一时间只放一个调用进来，后到的在数据库里排队，等前一个放开再进。
// 与 withBomJobLock 的区别：那个是后台任务的「拿不到就报忙」，这个是等着——等的时间就是前一个调用用掉的时间。
// 适用范围：一小段「先读状态、再写入」的临界区，几个请求几乎同时到达时，只靠开头那一次读会两边都看到旧状态
// （对方还没提交的写入它看不到）。拿到锁之后再读，读到的一定是前一个提交之后的结果。
//
// 锁在一个单独的连接上，取自 getDbPool 那个池（不是 Payload 的连接池，两个池互不挤占）；连接断了数据库自动放开。
// 等待的请求各占一个这样的连接，所以临界区必须短。长任务用 withBomJobLock
export const withAdvisoryLock = async <T>(classId: number, key: string, work: () => Promise<T>): Promise<T> => {
  const client = await getDbPool().connect()
  try {
    await client.query('SELECT pg_advisory_lock($1::int, hashtext($2::text))', [classId, key])
    return await work()
  } finally {
    await client.query('SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [classId, key]).catch(() => undefined)
    client.release()
  }
}

// 事务级咨询锁：取在请求所在的事务上，事务提交或回滚时由数据库自动放开，同一个事务里重复取不会自己等自己。
// 类号与键和会话级的是同一把锁（数据库里共用一个锁空间）：一边用 withAdvisoryLock、一边用它的两个调用照常互相排队。
//
// 用在集合的变更钩子里最合适：核对与写入本来就在请求的事务里，但几个事务同时核对时都看不到对方还没提交的写入，
// 两边都核对通过、都写下，留下谁也没拦住的结果。先取这把锁再核对，后到的事务要等先来的提交或回滚之后才读得到它的结果，
// 锁也不用自己放开。同一次请求里不要再用 withAdvisoryLock 取同一个键：那是在另一条连接上等这一条，会永远等下去。
//
// 连接的取法见 transactionClientOf（同事务里写原生 SQL 的地方也用它）。
// 请求没有事务、或者适配器登记的结构里找不到这个连接时不排队，返回 false，由调用方决定怎么办
export const lockInTransaction = async (payload: Payload, req: PayloadRequest, classId: number, key: string): Promise<boolean> => {
  const client = await transactionClientOf(payload, req)
  if (!client) return false
  await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))', [classId, key])
  return true
}

// 试取会话级咨询锁：拿到才执行 work，拿不到立刻走 whenBusy（不排队）。留给「每分钟的定时轮」这类周期任务——
// 多个 Worker 同时到点时只有一个执行，其余这一轮直接跳过，下一轮再来；锁在同一个连接上取、做完就放，连接断自动放开
export const tryWithAdvisoryLock = async <T>(classId: number, key: string, work: () => Promise<T>, whenBusy: () => T): Promise<T> => {
  const client = await getDbPool().connect()
  try {
    const result = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1::int, hashtext($2::text)) AS locked', [classId, key])
    if (result.rows[0]?.locked !== true) return whenBusy()
    try {
      return await work()
    } finally {
      await client.query('SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [classId, key]).catch(() => undefined)
    }
  } finally {
    client.release()
  }
}
