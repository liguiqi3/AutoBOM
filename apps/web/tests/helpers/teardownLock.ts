import type { PoolClient } from 'pg'

// 带事务的收尾之间会死锁（2026-12-06 在全量模拟里实测到一次，PostgreSQL 日志：两个并行用例文件的收尾事务
// 都停在 DELETE FROM users 的级联上，互相等对方锁住的通知行）。
// 成因：收尾都是「先按对象删通知 → 再删账号（外键级联删这个账号名下全部通知）」；对方文件的账号会收到
// 本用例导入完成的「待复核」通知，反过来也一样，于是同一批通知行被两边以相反的顺序锁住。
// 做法：带事务的收尾在 BEGIN 之后先拿同一把事务级咨询锁，收尾事务之间排队执行、不再交错；
// 事务提交或回滚时锁自动释放，不需要（也不能）显式解锁
export const TEARDOWN_LOCK_ID = 2026120601

export const lockTeardown = (client: PoolClient) => client.query('SELECT pg_advisory_xact_lock($1)', [TEARDOWN_LOCK_ID])
