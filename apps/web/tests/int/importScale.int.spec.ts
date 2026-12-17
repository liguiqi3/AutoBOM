// @vitest-environment node
import type { Job } from 'bullmq'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

// 大批量 BOM 的导入（真实数据库 + 对象存储）：一次导入 260 行，是连接池（20 个连接）的十几倍。
//   2026-11-30 抓到的缺陷：暂存与正式行按 200 / 100 一块、块内全部同时放出去，等于没限流；
//   每条写入的事务读回文档时还会解析角色（导入任务 → 触发人 → 角色），角色查询另开一个连接——
//   并发到 19 个连接池就满了：握着连接的等第二个、排队的等第一个，5 秒后一起超时，任务失败；
//   刚好卡在边界时角色查询的超时被吞掉，读出来的账号被当成没有任何权限
//   修复：角色查询并进调用方的事务（identity/services/roleResolution.ts）、批量写入的同时在途条数有上限
//   （conversion/services/imports/shared.ts 的 mapInChunks）
// 这条路径原先没有任何用例覆盖（端到端用的样本只有 3 行）。用例自建的记录全部按 ID 清理
const ROWS = 260
const PASSWORD = 'TestPassword123!'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

type Track = { users: string[]; customers: string[]; stored: string[]; jobs: string[]; staging: string[]; bomFiles: string[]; rows: string[]; runs: string[]; candidates: string[] }
const emptyTrack = (): Track => ({ users: [], customers: [], stored: [], jobs: [], staging: [], bomFiles: [], rows: [], runs: [], candidates: [] })

describe('大批量 BOM 的导入', () => {
  let payload: Payload
  const marker = `scale-${Date.now().toString(36)}`
  const track: Track = emptyTrack()
  let customerId = ''
  let userId = ''

  beforeAll(async () => {
    payload = await getPayload({ config })
    const customer = await payload.create({ collection: 'customers', data: { name: `${marker}`, code: `${marker}`, status: 'active' }, overrideAccess: true })
    track.customers.push(String(customer.id))
    customerId = String(customer.id)
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}@autobom.test`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    userId = String(user.id)
  })

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      // 只清理本用例创建的数据：先查出具体 ID，再按 ID 删，放进一个事务
      const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
      const staging = await ids('SELECT id FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [track.jobs])
      const rows = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
      const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
      // 对象存储里的文件不参与外键：记下位置，删完记录再删
      const objects = (await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [track.stored])).rows
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [track.bomFiles])
      await client.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [staging])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        track.users,
        [...track.users, ...track.customers, ...track.stored, ...track.jobs, ...track.bomFiles, ...rows, ...runs, ...candidates],
      ])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [track.stored])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [track.jobs])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
      await client.query('COMMIT')
      for (const object of objects as Array<{ bucket: string; storage_key: string }>) {
        await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('260 行全部进暂存与正式记录，任务完成；读回的文档里触发人带着自己的权限点', async () => {
    // 一份 260 行的 BOM：位号、数量、性能参数、厂商 PN 列、客户封装。描述是编的，库里没有能匹配上的物料
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('客户BOM')
    worksheet.addRow(['位号', '数量', '性能参数', '厂商PN列', '客户封装'])
    for (let index = 1; index <= ROWS; index += 1) {
      worksheet.addRow([`R${1000 + index}`, (index % 9) + 1, `规模用例的物料 ${marker} 第 ${index} 行`, '', '0603'])
    }
    const filename = `scale-${marker}.xlsx`
    const stored = await putObject({ type: 'bom', originalFilename: filename, buffer: Buffer.from(await workbook.xlsx.writeBuffer()), contentType: XLSX })
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: {
        filename: stored.filename,
        originalFilename: filename,
        mimeType: XLSX,
        size: stored.size,
        sha256: stored.sha256,
        storageKey: stored.storageKey,
        bucket: stored.bucket,
        uploadedBy: userId,
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    track.stored.push(String(storedFile.id))
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: String(storedFile.id),
        sourceHash: stored.sha256,
        status: 'queued',
        retryCount: 0,
        rollbackable: true,
        triggeredBy: userId,
        stagingStats: { customerId },
      },
      overrideAccess: true,
    })
    track.jobs.push(String(job.id))

    // 与 run-fixture-batch.ts 一样：脚本里没有 BullMQ 的 Job 对象，直接调用处理函数
    const result = await processBomImport({
      data: { importJobId: job.id, storedFileId: storedFile.id, customerId, uploadedBy: userId },
      attemptsMade: 1,
    } as unknown as Job<BomImportJobData>)

    expect(result.bomFileId).toBeTruthy()
    track.bomFiles.push(String(result.bomFileId))
    track.runs.push(String(result.matchingRunId))
    const pool = getDbPool()
    const staging = await pool.query('SELECT count(*)::int AS count FROM staging_bom_rows WHERE import_job_id = $1', [job.id])
    const rows = await pool.query('SELECT count(*)::int AS count FROM bom_rows WHERE bom_file_id = $1', [result.bomFileId])
    expect(staging.rows[0].count).toBe(ROWS)
    expect(rows.rows[0].count).toBe(ROWS)

    const finished = await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })
    expect(finished.status).toBe('completed')
    expect(finished.finalStats).toMatchObject({ rowCount: ROWS, bomFile: result.bomFileId, matchedRows: 0, pendingRows: ROWS })
    // 转化结果文件随任务一起清理
    track.stored.push(String((finished.finalStats as { conversionFile?: string }).conversionFile))

    // 读回暂存行：导入任务与触发人展开后，触发人带着自己的权限点（角色查询没有被取连接超时吞掉）
    const role = await payload.findByID({ collection: 'roles', id: await roleId(payload, 'engineer'), depth: 0, overrideAccess: true })
    const sample = await payload.find({ collection: 'staging-bom-rows', where: { importJob: { equals: job.id } }, limit: 1, depth: 2, overrideAccess: true })
    expect(sample.docs[0].importJob).toMatchObject({ triggeredBy: { permissions: role.permissions } })
  }, 240_000)
})
