// @vitest-environment node
import { randomBytes } from 'node:crypto'

import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { can, canAccessCustomer } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { listOutbox } from '@/lib/messaging'
import { deleteObject } from '@/lib/storage/objectStorage'
import { seedDemo, type DemoBom } from '../../scripts/lib/demoSeed'
import { appLogin } from '../helpers/appLogin'
import { makeFixtureBom } from '../helpers/makeFixtureBom'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// pnpm seed:demo 的核心逻辑（scripts/lib/demoSeed.ts），用一份运行时生成的小 BOM 走真实的导入与匹配：
//   试用账号只有普通用户权限、只看得到演示客户；示例 BOM 记在试用账号名下并归到演示项目；
//   重复执行不产生重复数据；reviewed 的那几份匹配上的行被确认掉；邮箱已经是别的角色的账号时拒绝、且不改动那个账号。
// 不导入规则、物料库与真值表（那三个文件很大，全量模拟与真实部署里各自跑一次）

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

describe('演示数据（seed:demo）', () => {
  const marker = randomBytes(4).toString('hex')
  const email = `${marker}-demo@autobom.local`
  const password = 'Demo@123456'
  const customerCode = `DEMO-T-${marker}`
  // 只建客户、不预置 BOM 的那位演示客户
  const extraCustomerCode = `DEMO-NT-${marker}`
  const projectCode = `DEMO-TP-${marker}`
  // 试用账号自己的物料库（清单第 206 节）：测试传一份运行时生成的小工作簿
  const libraryName = `演示自建库 ${marker}`
  let libraryId = ''
  let payload: Payload
  let bom: DemoBom
  let customerId = ''
  let extraCustomerId = ''
  let projectId = ''
  let bomFileId = ''
  let demoUserId = ''
  const userIds: string[] = []

  beforeAll(async () => {
    payload = await getPayload({ config })
    bom = {
      file: await makeFixtureBom(),
      label: `demo-seed-${marker}.xlsx`,
      customer: { name: `演示客户 ${marker}`, code: customerCode },
      project: { name: `演示项目 ${marker}`, code: projectCode },
      review: 'open',
    }
  })

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      const users = await client.query('select id from users where email = any($1::text[])', [[email, `${marker}-admin@autobom.local`]])
      const userIdList = users.rows.map((row: { id: string }) => row.id)
      const jobs = await client.query('select id from import_jobs where triggered_by_id = any($1::uuid[])', [userIdList])
      const jobIdList = jobs.rows.map((row: { id: string }) => row.id)
      const boms = await client.query('select id from bom_files where customer_id = (select id from customers where code = $1)', [customerCode])
      const bomIdList = boms.rows.map((row: { id: string }) => row.id)
      const stored = await client.query('select bucket, storage_key from stored_files where uploaded_by_id = any($1::uuid[])', [userIdList])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIdList, bomIdList])
      await client.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [userIdList])
      await client.query('DELETE FROM bom_status_transitions WHERE bom_file_id = ANY($1::uuid[])', [bomIdList])
      await client.query('DELETE FROM bom_row_comments WHERE bom_file_id = ANY($1::uuid[])', [bomIdList])
      await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [bomIdList])
      await client.query('DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [bomIdList])
      await client.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [bomIdList])
      await client.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [bomIdList])
      await client.query('DELETE FROM bom_files_rels WHERE parent_id = ANY($1::uuid[]) OR bom_files_id = ANY($1::uuid[])', [bomIdList])
      await client.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [jobIdList])
      await client.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [jobIdList])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobIdList])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomIdList])
      await client.query('DELETE FROM projects WHERE code = $1', [projectCode])
      // 焊接演示板记在试用账号名下：板子的建立人不允许为空，板子（连进度与原始文件的关系）要删在账号之前
      const boards = await client.query('select id from solder_boards where created_by_id = ANY($1::uuid[])', [userIdList])
      const boardIdList = boards.rows.map((row: { id: string }) => row.id)
      await client.query('DELETE FROM solder_progress WHERE board_id = ANY($1::uuid[]) OR user_id = ANY($2::uuid[])', [boardIdList, userIdList])
      await client.query('DELETE FROM solder_boards_rels WHERE parent_id = ANY($1::uuid[])', [boardIdList])
      await client.query('DELETE FROM solder_boards WHERE id = ANY($1::uuid[])', [boardIdList])
      await client.query('DELETE FROM material_favorites WHERE user_id = ANY($1::uuid[])', [userIdList])
      await client.query('DELETE FROM material_parameters WHERE material_id IN (SELECT id FROM materials WHERE material_code LIKE $1)', [`${marker}-L%`])
      await client.query('DELETE FROM material_aliases WHERE material_id IN (SELECT id FROM materials WHERE material_code LIKE $1)', [`${marker}-L%`])
      await client.query('DELETE FROM materials WHERE material_code LIKE $1', [`${marker}-L%`])
      await client.query('DELETE FROM material_libraries WHERE owner_id = ANY($1::uuid[]) OR name = $2', [userIdList, libraryName])
      await client.query('DELETE FROM stored_files WHERE uploaded_by_id = ANY($1::uuid[])', [userIdList])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIdList])
      await client.query('DELETE FROM customers WHERE code = $1 OR code = $2', [customerCode, extraCustomerCode])
      await client.query('COMMIT')
      for (const row of stored.rows as Array<{ bucket: string; storage_key: string }>) await deleteObject(row.bucket, row.storage_key).catch(() => undefined)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('试用账号只有普通用户权限、只看得到演示客户；示例 BOM 走了真实的导入与匹配，记在试用账号名下', async () => {
    const result = await seedDemo({ payload, email, password, boms: [bom], ruleFiles: [], log: () => undefined })
    expect(result.account).toMatchObject({ email, roleCode: 'user' })
    expect(result.account.customerIds).toHaveLength(1)
    customerId = String(result.account.customerIds[0])
    demoUserId = result.account.id
    userIds.push(demoUserId)
    expect(result.ruleVersion).toBeNull()

    const user = await payload.findByID({ collection: 'users', id: demoUserId, depth: 0 })
    expect(user.dataScope).toBe('customers')
    expect(can(user, 'bom.import')).toBe(true)
    expect(can(user, 'bom.review')).toBe(true)
    expect(can(user, 'users.manage')).toBe(false)
    expect(can(user, 'rules.publish')).toBe(false)
    expect(canAccessCustomer(user, customerId)).toBe(true)
    expect(canAccessCustomer(user, '00000000-0000-4000-8000-000000000000')).toBe(false)
    // 账号能用给定的口令登录，别的口令不行
    await expect(appLogin(payload, { email, password })).resolves.toMatchObject({ token: expect.any(String) })
    await expect(appLogin(payload, { email, password: 'not-the-password' })).rejects.toThrow()
    // 建试用账号不发验证邮件（Payload 建账号时默认会发一封）：这个账号收不到信，在真实部署上也不该往外发
    expect(listOutbox({ channel: 'email', to: email })).toHaveLength(0)

    expect(result.boms).toHaveLength(1)
    expect(result.boms[0]).toMatchObject({ created: true, rows: 3 })
    bomFileId = String(result.boms[0]?.bomFileId)
    const bomFile = await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 0 })
    expect(relationId(bomFile.customer)).toBe(customerId)
    const project = await payload.find({ collection: 'projects', where: { code: { equals: projectCode } }, limit: 1, depth: 0 })
    projectId = String(project.docs[0]?.id)
    expect(project.docs[0]).toMatchObject({ name: `演示项目 ${marker}` })
    expect(relationId(bomFile.project)).toBe(projectId)
    const job = await payload.find({ collection: 'import-jobs', where: { triggeredBy: { equals: demoUserId } }, limit: 5, depth: 0 })
    expect(job.docs[0]?.triggeredBy).toBe(demoUserId)
    expect((job.docs[0]?.stagingStats as Record<string, unknown>)?.demo).toBe(true)
  })

  // 清单第 166 节：示例清单里写了客户、不预置的示例（多料号的 IO 板），它的客户也要建出来放进试用账号的范围——
  // 上传页选用示例时按客户名把客户切过去，账号的范围里没有这位客户就切不了、也导不进去
  it('只建客户、不预置 BOM 的演示客户：建出来、放进试用账号的范围，不建项目也不导 BOM；重复执行不重复建', async () => {
    const extra = { name: `不预置示例的客户 ${marker}`, code: extraCustomerCode }
    const first = await seedDemo({ payload, email, password, customers: [extra], boms: [bom], accountsOnly: true, log: () => undefined })
    expect(first.account.id).toBe(demoUserId)
    expect(first.account.customerIds).toHaveLength(2)
    const extraCustomer = await payload.find({ collection: 'customers', where: { code: { equals: extraCustomerCode } }, limit: 1, depth: 0 })
    expect(extraCustomer.totalDocs).toBe(1)
    extraCustomerId = String(extraCustomer.docs[0]?.id)
    expect(extraCustomer.docs[0]).toMatchObject({ name: extra.name })
    expect(first.account.customerIds).toContain(extraCustomerId)
    const user = await payload.findByID({ collection: 'users', id: demoUserId, depth: 0 })
    expect(canAccessCustomer(user, extraCustomerId)).toBe(true)
    expect(canAccessCustomer(user, customerId)).toBe(true)
    // 不预置：这位客户名下没有项目，也没有 BOM
    expect((await payload.count({ collection: 'projects', where: { customer: { equals: extraCustomerId } } })).totalDocs).toBe(0)
    expect((await payload.count({ collection: 'bom-files', where: { customer: { equals: extraCustomerId } } })).totalDocs).toBe(0)
    // 重复执行：客户还是原来那一条，账号还是原来那一个
    const again = await seedDemo({ payload, email, password, customers: [extra], boms: [bom], accountsOnly: true, log: () => undefined })
    expect(again.account.id).toBe(demoUserId)
    expect(again.account.customerIds).toHaveLength(2)
    expect((await payload.count({ collection: 'customers', where: { code: { equals: extraCustomerCode } } })).totalDocs).toBe(1)
    // 账号的范围就是这次给的客户：不带这一位再执行一次，范围里就没有它了（脚本每次都从示例清单里取全，所以线上不会漏）
    const without = await seedDemo({ payload, email, password, boms: [bom], accountsOnly: true, log: () => undefined })
    expect(without.account.customerIds).toEqual([customerId])
  })

  it('重复执行不产生重复数据：客户、项目、账号、BOM 都还是原来那一条', async () => {
    const again = await seedDemo({ payload, email, password, boms: [bom], ruleFiles: [], log: () => undefined })
    expect(again.account.id).toBe(demoUserId)
    expect(again.boms[0]?.created).toBe(false)
    expect(again.boms[0]?.bomFileId).toBe(bomFileId)
    expect((await payload.count({ collection: 'customers', where: { code: { equals: customerCode } } })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'projects', where: { code: { equals: projectCode } } })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'users', where: { email: { equals: email } } })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'bom-files', where: { customer: { equals: customerId } } })).totalDocs).toBe(1)
    // 口令按每次传入的重置：换了口令，旧口令就登录不了
    const changed = await seedDemo({ payload, email, password: `${password}x`, boms: [bom], ruleFiles: [], log: () => undefined })
    expect(changed.boms[0]?.bomFileId).toBe(bomFileId)
    await expect(appLogin(payload, { email, password })).rejects.toThrow()
    await expect(appLogin(payload, { email, password: `${password}x` })).resolves.toMatchObject({ token: expect.any(String) })
    // 改回去，后面的用例与收尾不受影响
    await seedDemo({ payload, email, password, boms: [bom], ruleFiles: [], log: () => undefined })
  })

  it('试用账号自己的物料库：建私有库、导入保留自己的编码，重复执行不重导', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Materials')
    sheet.addRow(['MaterialCode', 'Name', 'ManufacturerPN', 'Package'])
    sheet.addRow([`${marker}-L1`, 'Resistor 10kΩ 1%', `NVR-0603-1002F`, '0603'])
    sheet.addRow([`${marker}-L2`, 'Capacitor 100nF 50V', `KPC-0603-104-X7R-50-K`, '0603'])
    const bytes = Buffer.from(await book.xlsx.writeBuffer())
    const libraries = [{ name: libraryName, description: 'int 用例', filename: `demo-library-${marker}.xlsx`, bytes }]

    const first = await seedDemo({ payload, email, password, boms: [], ruleFiles: [], libraries, log: () => undefined })
    expect(first.libraries).toHaveLength(1)
    expect(first.libraries[0]).toMatchObject({ name: libraryName, revision: 2, materials: 2, created: true, imported: true })
    libraryId = String(first.libraries[0]?.id)
    // 私有库属于试用账号：库里是工作簿原来的编码（不换成 AB 编号）
    const codes = await getDbPool().query<{ material_code: string }>('SELECT material_code FROM materials WHERE library_id = $1::uuid ORDER BY material_code', [libraryId])
    expect(codes.rows.map((row) => row.material_code)).toEqual([`${marker}-L1`, `${marker}-L2`])
    const library = await payload.findByID({ collection: 'material-libraries', id: libraryId, depth: 0, overrideAccess: true })
    expect(relationId(library.owner)).toBe(demoUserId)
    expect(library).toMatchObject({ kind: 'private', revision: 2, materialCount: 2 })

    // 再跑一次：同名库、同一份文件（哈希相同）不再导，修订号还是 2
    const again = await seedDemo({ payload, email, password, boms: [], ruleFiles: [], libraries, log: () => undefined })
    expect(again.libraries[0]).toMatchObject({ id: libraryId, revision: 2, materials: 2, created: false, imported: false })
  })

  it('reviewed：匹配上的行替用户确认掉，确认之后没有行还停在「已匹配」', async () => {
    const before = await payload.count({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: bomFileId } }, { currentStatus: { equals: 'matched' } }] } })
    const result = await seedDemo({ payload, email, password, boms: [{ ...bom, review: 'reviewed' }], ruleFiles: [], log: () => undefined })
    expect(result.boms[0]?.created).toBe(false)
    expect(result.boms[0]?.bomFileId).toBe(bomFileId)
    expect(result.boms[0]?.matched).toBe(0)
    expect(result.boms[0]?.confirmed).toBe(before.totalDocs)
    const reviews = await payload.count({ collection: 'bom-row-reviews', where: { bomRow: { in: (await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: bomFileId } }, limit: 100, depth: 0 })).docs.map((row) => row.id) } } })
    expect(reviews.totalDocs).toBe(before.totalDocs)
  })

  it('accountsOnly 只管账号与客户：不动 BOM', async () => {
    const result = await seedDemo({ payload, email, password, boms: [bom], accountsOnly: true, log: () => undefined })
    expect(result.account.id).toBe(demoUserId)
    expect(result.boms).toEqual([])
    expect((await payload.count({ collection: 'bom-files', where: { customer: { equals: customerId } } })).totalDocs).toBe(1)
  })

  it('邮箱已经是别的角色的账号：拒绝，且不改动那个账号', async () => {
    const adminEmail = `${marker}-admin@autobom.local`
    const admin = await payload.create({
      collection: 'users',
      data: { email: adminEmail, username: `${marker}-admin`, password: 'Admin@123456', role: await roleId(payload, 'engineer'), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    userIds.push(String(admin.id))
    await expect(seedDemo({ payload, email: adminEmail, password, boms: [bom], accountsOnly: true, log: () => undefined })).rejects.toThrow('别的角色')
    const untouched = await payload.findByID({ collection: 'users', id: admin.id, depth: 0 })
    expect(relationId(untouched.role)).toBe(await roleId(payload, 'engineer'))
    expect(untouched.accessibleCustomers ?? []).toHaveLength(0)
    await expect(appLogin(payload, { email: adminEmail, password: 'Admin@123456' })).resolves.toMatchObject({ token: expect.any(String) })
    await expect(appLogin(payload, { email: adminEmail, password })).rejects.toThrow()
  })
})
