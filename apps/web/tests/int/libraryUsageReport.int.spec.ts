// @vitest-environment node
import { randomBytes } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as getLibraryUsageRoute } from '@/app/api/material-libraries/[id]/usage/route'
import config from '@/payload.config'
import type { User } from '@/payload-types'
import { getDbPool } from '@/lib/db/pool'
import { createLibrary, loadLibraryUsageReport } from '@/modules/materials'
import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'

// 私有库复用报告（清单第 209 节，真实数据库）：物料库的使用汇总（已用物料 / 使用率 / 涉及 BOM 与项目 / 确认行数）、
// 最常被复用的物料与还没用上的物料；读得到库的账号都能看，使用数据按客户范围收窄（范围是「全部」的账号看全量），
// 读不到这个库的账号 403；接口走同样的判定
// 这个路由经 next/headers 读请求头；直接调处理函数时把当前这一次请求的头交进去
const scope = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => scope.headers }))

type Account = User & { collection: 'users' }
const PASSWORD = 'UsageReport@123456'
const ORIGIN = 'http://localhost:3000'

const scopedHeaders = (cookie?: string) => {
  const headers = new Headers({ 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}) })
  scope.headers = headers
  return headers
}
const usageRouteFor = (id: string, cookie?: string) =>
  getLibraryUsageRoute(new Request(`${ORIGIN}/api/material-libraries/${id}/usage`, { headers: scopedHeaders(cookie) }), {
    params: Promise.resolve({ id }),
  })

describe('私有库复用报告', () => {
  const marker = `lur-${randomBytes(4).toString('hex')}`
  const pool = getDbPool()
  let payload: Payload
  let admin: Account
  let owner: Account
  let other: Account
  let ownerCookie = ''
  let otherCookie = ''
  let libraryId = ''
  const userIds: string[] = []
  const customerIds: string[] = []
  const materialIds: string[] = []
  const libraryIds: string[] = []
  const storedFileIds: string[] = []
  const bomFileIds: string[] = []
  const bomRowIds: string[] = []
  let materialA = ''
  let materialB = ''
  let materialC = ''
  let customerA = ''
  let customerB = ''

  const account = async (role: string, accessibleCustomers: string[] = []) => {
    const created = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-${userIds.length + 1}@autobom.test`,
        password: PASSWORD,
        role: await roleId(payload, role),
        status: 'active',
        _verified: true,
        accessibleCustomers,
      } as never,
      overrideAccess: true,
    })
    userIds.push(String(created.id))
    const login = await appLogin(payload, { email: `${marker}-${userIds.length}@autobom.test`, password: PASSWORD })
    return {
      user: { ...(await payload.findByID({ collection: 'users', id: String(created.id), depth: 0, overrideAccess: true })), collection: 'users' as const } as Account,
      cookie: `payload-token=${login.token}`,
    }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const customerOne = await payload.create({ collection: 'customers', data: { name: `示例客户甲 ${marker}`, code: `LUR-A-${marker.toUpperCase()}` } as never, overrideAccess: true })
    customerA = String(customerOne.id)
    customerIds.push(customerA)
    const customerTwo = await payload.create({ collection: 'customers', data: { name: `示例客户乙 ${marker}`, code: `LUR-B-${marker.toUpperCase()}` } as never, overrideAccess: true })
    customerB = String(customerTwo.id)
    customerIds.push(customerB)

    const adminAccount = await account('admin')
    admin = adminAccount.user
    // 普通用户只能看客户甲：复用报告只统计客户甲名下用过的物料
    const ownerAccount = await account('user', [customerA])
    owner = ownerAccount.user
    ownerCookie = ownerAccount.cookie
    const otherAccount = await account('user')
    other = otherAccount.user
    otherCookie = otherAccount.cookie

    const library = await createLibrary(payload, { user: owner, name: `复用报告 ${marker}`, description: '复用报告测试' })
    libraryId = String(library.id)
    libraryIds.push(libraryId)

    const mkMaterial = async (suffix: string, name: string) => {
      const doc = await payload.create({
        collection: 'materials',
        data: { library: libraryId, materialCode: `${marker}-${suffix}`, normalizedName: name, manufacturerPN: `PN-${marker}-${suffix}` } as never,
        overrideAccess: true,
      })
      materialIds.push(String(doc.id))
      return String(doc.id)
    }
    materialA = await mkMaterial('A', 'Resistor 10k 1%')
    materialB = await mkMaterial('B', 'Capacitor 100nF 50V')
    materialC = await mkMaterial('C', 'Diode 100V 200mA')

    // 三份 BOM 与三行、三条使用现状：A 在客户甲的两个项目里各用一次，B 在客户乙的项目里用一次，C 没用过
    const seedUsage = async (customerId: string, projectName: string, materialId: string) => {
      const sf = await pool.query<{ id: string }>(
        `INSERT INTO stored_files (filename, original_filename, size, sha256, storage_key, bucket, source_type)
         VALUES ($1, $1, 1, $2, $3, 'autobom', 'bom') RETURNING id`,
        [`${marker}.xlsx`, `${marker}-${randomBytes(4).toString('hex')}`, `raw/${marker}/${randomBytes(4).toString('hex')}.xlsx`],
      )
      storedFileIds.push(sf.rows[0]!.id)
      const bf = await pool.query<{ id: string }>(
        `INSERT INTO bom_files (file_id, customer_id, version_label, hash, parse_status, row_count, project_name)
         VALUES ($1, $2, $3, $4, 'completed', 1, $5) RETURNING id`,
        [sf.rows[0]!.id, customerId, `${marker}-V1.xlsx`, `${marker}-${randomBytes(4).toString('hex')}`, projectName],
      )
      bomFileIds.push(bf.rows[0]!.id)
      const br = await pool.query<{ id: string }>(
        `INSERT INTO bom_rows (bom_file_id, customer_id, row_no, raw_data, current_status)
         VALUES ($1, $2, 1, '{}'::jsonb, 'confirmed') RETURNING id`,
        [bf.rows[0]!.id, customerId],
      )
      bomRowIds.push(br.rows[0]!.id)
      await pool.query(
        `INSERT INTO material_usages (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
         VALUES ($1, $2, $3, $4, $5, 2, 2, now() - interval '2 days', now(), 'sync')`,
        [materialId, bf.rows[0]!.id, br.rows[0]!.id, customerId, projectName],
      )
    }
    await seedUsage(customerA, `${marker}-项目甲`, materialA)
    await seedUsage(customerA, `${marker}-项目乙`, materialA)
    await seedUsage(customerB, `${marker}-项目丙`, materialB)
  })

  afterAll(async () => {
    await pool.query('DELETE FROM material_usages WHERE material_id = ANY($1::uuid[])', [materialIds])
    if (bomRowIds.length) await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [bomRowIds])
    if (bomFileIds.length) await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomFileIds])
    if (storedFileIds.length) await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedFileIds])
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, [...libraryIds, ...userIds]])
    await pool.query('DELETE FROM material_favorites WHERE material_id = ANY($1::uuid[])', [materialIds])
    await pool.query('DELETE FROM material_parameters WHERE library_id = ANY($1::uuid[]) OR material_id = ANY($2::uuid[])', [libraryIds, materialIds])
    await pool.query('DELETE FROM material_aliases WHERE library_id = ANY($1::uuid[]) OR material_id = ANY($2::uuid[])', [libraryIds, materialIds])
    await pool.query('DELETE FROM material_library_members WHERE library_id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM material_library_revisions WHERE library_id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materialIds])
    await pool.query('DELETE FROM material_libraries WHERE id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customerIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
  })

  it('范围是「全部」的账号看到整个库：使用率、BOM 与项目数、最常复用的物料与还没用上的物料', async () => {
    const report = await loadLibraryUsageReport(payload, { user: admin, libraryId })
    expect(report.library).toMatchObject({ id: libraryId, name: `复用报告 ${marker}`, kind: 'private' })
    expect(report.customerScoped).toBe(false)
    expect(report.totals).toMatchObject({
      materials: 3,
      usedMaterials: 2,
      usageRatePct: 66.7,
      usageRows: 3,
      bomCount: 3,
      projectCount: 3,
    })
    expect(report.totals.firstUsedAt).toEqual(expect.any(String))
    expect(report.totals.lastUsedAt).toEqual(expect.any(String))
    expect(report.topMaterials.map((item) => [item.materialId, item.bomCount, item.projectCount, item.usageRows])).toEqual([
      [materialA, 2, 2, 2],
      [materialB, 1, 1, 1],
    ])
    expect(report.topMaterials[0]).toMatchObject({ materialCode: `${marker}-A`, normalizedName: 'Resistor 10k 1%' })
    expect(report.unusedMaterials).toEqual({
      total: 1,
      sample: [{ materialId: materialC, materialCode: `${marker}-C`, normalizedName: 'Diode 100V 200mA' }],
    })
  })

  it('客户范围受限的账号只看得到自己客户名下的使用；读不到这个库的账号 403、不存在的库 422', async () => {
    const ownerReport = await loadLibraryUsageReport(payload, { user: owner, libraryId })
    expect(ownerReport.customerScoped).toBe(true)
    expect(ownerReport.totals).toMatchObject({ materials: 3, usedMaterials: 1, usageRatePct: 33.3, usageRows: 2, bomCount: 2, projectCount: 2 })
    expect(ownerReport.topMaterials.map((item) => item.materialId)).toEqual([materialA])
    expect(ownerReport.unusedMaterials.total).toBe(2)
    expect(ownerReport.unusedMaterials.sample.map((item) => item.materialCode)).toEqual([`${marker}-B`, `${marker}-C`])

    await expect(loadLibraryUsageReport(payload, { user: other, libraryId })).rejects.toMatchObject({ status: 403 })
    await expect(loadLibraryUsageReport(payload, { user: admin, libraryId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ status: 422 })
    await expect(loadLibraryUsageReport(payload, { user: null, libraryId })).rejects.toMatchObject({ status: 401 })
  })

  it('接口：登录后 200 返回同一份报告；未登录 401、别的账号 403', async () => {
    const ok = await usageRouteFor(libraryId, ownerCookie)
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as { success: boolean; report: { totals: { usedMaterials: number; materials: number } } }
    expect(body.success).toBe(true)
    expect(body.report.totals).toMatchObject({ materials: 3, usedMaterials: 1 })

    const anonymous = await usageRouteFor(libraryId)
    expect(anonymous.status).toBe(401)
    const forbidden = await usageRouteFor(libraryId, otherCookie)
    expect(forbidden.status).toBe(403)
  })
})
