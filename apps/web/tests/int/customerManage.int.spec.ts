// @vitest-environment node
import { readFile, rm } from 'node:fs/promises'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Job } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import type { StoredFile, User } from '@/payload-types'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { getImportTemplate, processCustomerImport, type AdminImportJobData } from '@/modules/conversion'
import { createCustomer, deleteCustomer, exportCustomers, listCustomers, updateCustomer } from '@/modules/customers'
import {
  buildCustomerWorkbookBuffer,
  parseCustomerWorkbookBuffer,
} from '@/modules/customers/services/customerSheet'
import { roleId } from '../helpers/roles'

// 客户列表（清单第 208 节，真实数据库）：服务层的新建 / 查询 / 修改 / 删除与导出，以及客户 Excel 导入（暂存、校验、按编码或名称更新、幂等）
const PASSWORD = 'TestPassword123!'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

describe('客户列表：增删改查、导出与 Excel 导入', () => {
  const stamp = Date.now().toString(36).toUpperCase()
  const marker = `int-cust-${stamp.toLowerCase()}`
  const pool = getDbPool()
  let payload: Payload
  let admin: User & { collection: 'users' }
  let viewer: User & { collection: 'users' }
  const customerIds: string[] = []
  const userIds: string[] = []
  const jobIds: string[] = []
  const projectIds: string[] = []
  const storedObjectKeys: string[] = []
  let dir = ''

  const account = async (role: string) => {
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}-${userIds.length + 1}@autobom.test`, password: PASSWORD, role, status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    return { ...(await payload.findByID({ collection: 'users', id: String(user.id), depth: 0, overrideAccess: true })), collection: 'users' as const }
  }

  const importCustomers = async (file: string, buffer: Buffer) => {
    const filename = `${marker}-${path.basename(file)}-${Date.now()}.xlsx`
    const stored = await putObject({ type: 'customers', originalFilename: filename, buffer, contentType: XLSX })
    storedObjectKeys.push(`${stored.bucket}/${stored.storageKey}`)
    const storedFile = (await ensureStoredFileRecord(payload, {
      storageKey: stored.storageKey,
      filename: stored.filename,
      originalFilename: filename,
      mimeType: XLSX,
      size: stored.size,
      sha256: stored.sha256,
      bucket: stored.bucket,
      uploadedBy: String(admin.id),
      sourceType: 'customers',
    })) as StoredFile
    const job = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'customer_import', sourceFile: storedFile.id, sourceHash: stored.sha256, status: 'queued', retryCount: 0, triggeredBy: admin.id },
      overrideAccess: true,
    })
    jobIds.push(String(job.id))
    const stats = await processCustomerImport({
      data: { importJobId: String(job.id), storedFileId: storedFile.id, triggeredBy: String(admin.id) },
      attemptsMade: 0,
    } as unknown as Job<AdminImportJobData>)
    return { jobId: String(job.id), sha256: stored.sha256, stats }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-customer-manage-'))
    admin = await account(await roleId(payload, 'admin'))
    viewer = await account(await roleId(payload, 'user'))
  })

  afterAll(async () => {
    const targets = [...customerIds, ...jobIds, ...userIds, ...projectIds]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM staging_customer_records WHERE import_job_id = ANY($1::uuid[])', [jobIds])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobIds])
    await pool.query('DELETE FROM stored_files WHERE original_filename LIKE $1', [`${marker}%`])
    await pool.query('DELETE FROM projects WHERE id = ANY($1::uuid[])', [projectIds])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customerIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    for (const key of storedObjectKeys) {
      const separator = key.indexOf('/')
      await deleteObject(key.slice(0, separator), key.slice(separator + 1)).catch(() => undefined)
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  })

  it('新建、查询、修改、删除：编码自动生成、重名拒绝、范围外不可见、有引用时删除被拒', async () => {
    const created = await createCustomer(payload, admin, {
      name: `示例客户甲 ${marker}`,
      aliases: ['甲别名', 'ALT-A'],
      contact: '张工',
      phone: '13800000000',
      email: 'demo-a@example.com',
      notes: '初始备注',
    })
    customerIds.push(created.id)
    expect(created.code.length).toBeGreaterThan(0)
    expect(created).toMatchObject({ status: 'active', contact: '张工', phone: '13800000000', email: 'demo-a@example.com', aliases: ['甲别名', 'ALT-A'] })

    // 重名（大小写不敏感）与缺名称
    await expect(createCustomer(payload, admin, { name: `示例客户甲 ${marker}` })).rejects.toMatchObject({ status: 422 })
    await expect(createCustomer(payload, admin, { name: '   ' })).rejects.toMatchObject({ status: 422 })
    await expect(createCustomer(payload, viewer, { name: `${marker}-no-perm` })).rejects.toMatchObject({ status: 403 })

    // 改名称、状态、别名与联系方式：没带的联系方式保留
    const updated = await updateCustomer(payload, admin, created.id, { status: 'inactive', contact: '李工', aliases: ['新别名'] })
    expect(updated).toMatchObject({ status: 'inactive', contact: '李工', phone: '13800000000', aliases: ['新别名'] })
    // 列表：管理员搜得到；普通用户按客户范围收窄（只给他一个客户，他只看得到那个，看不到另一个）
    const hidden = await createCustomer(payload, admin, { name: `范围外客户 ${marker}` })
    customerIds.push(hidden.id)
    await payload.update({ collection: 'users', id: viewer.id, data: { accessibleCustomers: [created.id] }, overrideAccess: true })
    viewer = { ...(await payload.findByID({ collection: 'users', id: viewer.id, depth: 0, overrideAccess: true })), collection: 'users' as const }
    const byAdmin = await listCustomers(payload, admin, { q: marker, status: 'inactive', page: 1, limit: 10 })
    expect(byAdmin.customers.map((item) => item.id)).toContain(created.id)
    expect(byAdmin.pagination.totalDocs).toBe(1)
    const byViewer = await listCustomers(payload, viewer, { q: marker, page: 1, limit: 10 })
    expect(byViewer.customers.map((item) => item.id)).toEqual([created.id])
    await expect(updateCustomer(payload, viewer, created.id, { notes: 'x' })).rejects.toMatchObject({ status: 403 })

    // 有项目引用的客户不能删；没有引用的空客户可以删
    const project = await payload.create({
      collection: 'projects',
      data: { name: `${marker}-proj`, code: `P-${stamp}`, customer: created.id, status: 'active' },
      overrideAccess: true,
    })
    projectIds.push(String(project.id))
    await expect(deleteCustomer(payload, admin, created.id)).rejects.toMatchObject({ status: 422 })
    const empty = await createCustomer(payload, admin, { name: `待删客户 ${marker}` })
    customerIds.push(empty.id)
    const removed = await deleteCustomer(payload, admin, empty.id)
    expect(removed).toEqual({ id: empty.id })
    await expect(updateCustomer(payload, admin, empty.id, { notes: 'x' })).rejects.toMatchObject({ status: 404 })
  }, 30_000)

  it('导出与导入：导出表头与导入一致；导入按编码或名称更新 / 新建、不合法行留在暂存、重跑不产生重复客户', async () => {
    const first = await createCustomer(payload, admin, { name: `导入旧客户 ${marker}`, code: `CODE-${stamp}-1`, notes: '旧备注' })
    customerIds.push(first.id)
    const exported = await exportCustomers(payload, admin, { q: `导入旧客户 ${marker}` })
    const parsedExport = await parseCustomerWorkbookBuffer(exported.buffer)
    expect(parsedExport).toHaveLength(1)
    expect(parsedExport[0]?.normalized).toMatchObject({ name: `导入旧客户 ${marker}`, code: `CODE-${stamp}-1` })

    const template = await getImportTemplate('customer_import')
    expect(template).not.toBeNull()
    expect((await parseCustomerWorkbookBuffer(template!)).length).toBeGreaterThan(0)

    const buffer = await buildCustomerWorkbookBuffer([
      // 已存在的客户按编码更新：改备注、加别名与联系方式、停用
      { name: `导入旧客户 ${marker}`, code: `CODE-${stamp}-1`, status: 'inactive', aliases: ['旧客户别名'], contact: '王工', phone: '', email: 'old@example.com', notes: '新备注' },
      // 新客户：编码给空，由钩子按名称生成
      { name: `导入新客户 ${marker}`, code: '', status: 'active', aliases: [], contact: '', phone: '', email: '', notes: '新建' },
      // 同一文件内编码重复
      { name: `重复编码客户 ${marker}`, code: `CODE-${stamp}-1`, status: 'active', aliases: [], contact: '', phone: '', email: '', notes: '' },
    ])
    const file = path.join(dir, 'customers.xlsx')
    await rm(file, { force: true })
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, buffer)
    const firstRun = await importCustomers(file, await readFile(file))
    expect(firstRun.stats).toMatchObject({ total: 3, created: 1, updated: 1, invalid: 1 })
    expect(firstRun.stats.issues.some((issue) => issue.message.includes('编码'))).toBe(true)

    const refreshed = await payload.findByID({ collection: 'customers', id: first.id, depth: 0, overrideAccess: true })
    expect(refreshed).toMatchObject({ status: 'inactive', notes: '新备注', contactInfo: { contact: '王工', email: 'old@example.com' } })
    const createdRows = await payload.find({ collection: 'customers', where: { name: { equals: `导入新客户 ${marker}` } }, depth: 0, overrideAccess: true })
    expect(createdRows.docs).toHaveLength(1)
    customerIds.push(String(createdRows.docs[0]!.id))

    const staging = await pool.query<{ validation_status: string; row_no: number }>(
      'SELECT validation_status::text AS validation_status, row_no::int AS row_no FROM staging_customer_records WHERE import_job_id = $1::uuid ORDER BY row_no',
      [firstRun.jobId],
    )
    expect(staging.rows).toEqual([
      { validation_status: 'committed', row_no: 2 },
      { validation_status: 'committed', row_no: 3 },
      { validation_status: 'invalid', row_no: 4 },
    ])
    const audits = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_logs WHERE action = 'import_customers' AND target_id = $1", [firstRun.jobId])
    expect(audits.rows[0]?.n).toBeGreaterThan(0)

    // 重跑同一个任务：不新增客户（新客户按名称匹配后更新），客户总数不变
    const totalBefore = (await payload.find({ collection: 'customers', where: { name: { contains: marker } }, depth: 0, overrideAccess: true, pagination: false })).totalDocs
    await processCustomerImport({
      data: { importJobId: firstRun.jobId, storedFileId: (await payload.findByID({ collection: 'import-jobs', id: firstRun.jobId, depth: 0, overrideAccess: true })).sourceFile as string, triggeredBy: String(admin.id) },
      attemptsMade: 1,
    } as unknown as Job<AdminImportJobData>)
    const totalAfter = (await payload.find({ collection: 'customers', where: { name: { contains: marker } }, depth: 0, overrideAccess: true, pagination: false })).totalDocs
    expect(totalAfter).toBe(totalBefore)
    expect(await listCustomers(payload, admin, { q: marker, limit: 100 })).toMatchObject({ pagination: { limit: 100 } })
  }, 60_000)
})
