import { expect, test } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config.js'
import { getDbPool } from '../../src/lib/db/pool'
import { createLibrary } from '../../src/modules/materials'
import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 私有库复用报告（清单第 209 节）：库里有三只物料、两只被 BOM 确认用过（A 两份、B 一份）、C 没用过。
// 管理员（范围是「全部」）打开「我的物料库」点复用报告：使用率 2 / 3、涉及 BOM 与项目、最常复用的 A 与还没用上的 C 都看得到
test.describe('私有库复用报告（页面）', () => {
  const marker = `e2e-lusage-${Date.now().toString(36)}`
  const adminEmail = `${marker}@autobom.test`
  let payload: Payload
  let adminId = ''
  let libraryId = ''
  const cleanup = {
    userIds: [] as string[],
    customerIds: [] as string[],
    libraryIds: [] as string[],
    materialIds: [] as string[],
    storedFileIds: [] as string[],
    bomFileIds: [] as string[],
    bomRowIds: [] as string[],
  }

  test.beforeAll(async () => {
    payload = await getPayload({ config })
    const pool = getDbPool()
    const admin = await payload.create({
      collection: 'users',
      data: { email: adminEmail, password: PASSWORD, role: await roleId(payload, 'admin'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    adminId = String(admin.id)
    cleanup.userIds.push(adminId)
    const adminDoc = await payload.findByID({ collection: 'users', id: adminId, depth: 0, overrideAccess: true })
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `E2E 复用客户 ${marker}`, code: `E2E-LUR-${marker.toUpperCase()}` } as never,
      overrideAccess: true,
    })
    cleanup.customerIds.push(String(customer.id))
    const library = await createLibrary(payload, { user: adminDoc as never, name: `E2E 复用库 ${marker}`, description: 'e2e 复用报告' })
    libraryId = String(library.id)
    cleanup.libraryIds.push(libraryId)

    const mkMaterial = async (suffix: string, name: string) => {
      const doc = await payload.create({
        collection: 'materials',
        data: { library: libraryId, materialCode: `${marker}-${suffix}`, normalizedName: name, manufacturerPN: `PN-${marker}-${suffix}` } as never,
        overrideAccess: true,
      })
      cleanup.materialIds.push(String(doc.id))
      return String(doc.id)
    }
    const materialA = await mkMaterial('A', 'Resistor 10k 1%')
    const materialB = await mkMaterial('B', 'Capacitor 100nF 50V')
    await mkMaterial('C', 'Diode 100V 200mA')

    for (const [projectName, materialId] of [
      [`${marker}-项目甲`, materialA],
      [`${marker}-项目乙`, materialA],
      [`${marker}-项目丙`, materialB],
    ] as const) {
      const sf = await pool.query<{ id: string }>(
        `INSERT INTO stored_files (filename, original_filename, size, sha256, storage_key, bucket, source_type)
         VALUES ($1, $1, 1, $2, $3, 'autobom', 'bom') RETURNING id`,
        [`${marker}.xlsx`, `${marker}-${Math.random().toString(36).slice(2)}`, `raw/${marker}/${Math.random().toString(36).slice(2)}.xlsx`],
      )
      cleanup.storedFileIds.push(sf.rows[0]!.id)
      const bf = await pool.query<{ id: string }>(
        `INSERT INTO bom_files (file_id, customer_id, version_label, hash, parse_status, row_count, project_name)
         VALUES ($1, $2, $3, $4, 'completed', 1, $5) RETURNING id`,
        [sf.rows[0]!.id, cleanup.customerIds[0]!, `${marker}-V1.xlsx`, `${marker}-${Math.random().toString(36).slice(2)}`, projectName],
      )
      cleanup.bomFileIds.push(bf.rows[0]!.id)
      const br = await pool.query<{ id: string }>(
        `INSERT INTO bom_rows (bom_file_id, customer_id, row_no, raw_data, current_status)
         VALUES ($1, $2, 1, '{}'::jsonb, 'confirmed') RETURNING id`,
        [bf.rows[0]!.id, cleanup.customerIds[0]!],
      )
      cleanup.bomRowIds.push(br.rows[0]!.id)
      await pool.query(
        `INSERT INTO material_usages (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
         VALUES ($1, $2, $3, $4, $5, 2, 2, now() - interval '1 day', now(), 'sync')`,
        [materialId, bf.rows[0]!.id, br.rows[0]!.id, cleanup.customerIds[0]!, projectName],
      )
    }
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    await pool.query('DELETE FROM material_usages WHERE material_id = ANY($1::uuid[])', [cleanup.materialIds])
    if (cleanup.bomRowIds.length) await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [cleanup.bomRowIds])
    if (cleanup.bomFileIds.length) await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [cleanup.bomFileIds])
    if (cleanup.storedFileIds.length) await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [cleanup.storedFileIds])
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [cleanup.userIds, [...cleanup.libraryIds, ...cleanup.userIds]])
    await pool.query('DELETE FROM material_library_members WHERE library_id = ANY($1::uuid[])', [cleanup.libraryIds])
    await pool.query('DELETE FROM material_library_revisions WHERE library_id = ANY($1::uuid[])', [cleanup.libraryIds])
    await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [cleanup.materialIds])
    await pool.query('DELETE FROM material_libraries WHERE id = ANY($1::uuid[])', [cleanup.libraryIds])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [cleanup.customerIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [cleanup.userIds])
  })

  test('打开复用报告：使用率、涉及 BOM 与项目、最常复用的物料与还没用上的物料', async ({ page }) => {
    const login = await page.request.post(`${serverURL}/api/auth/login`, { data: { identifier: adminEmail, password: PASSWORD }, headers: clientHeaders(serverURL) })
    expect(login.ok()).toBe(true)
    await page.goto(`${serverURL}/libraries`)
    await page.getByTestId(`library-usage-open-${libraryId}`).click()

    const panel = page.getByTestId(`library-usage-panel-${libraryId}`)
    await expect(panel).toBeVisible()
    const kpis = page.getByTestId(`library-usage-kpis-${libraryId}`)
    await expect(kpis).toContainText('2 / 3')
    await expect(kpis).toContainText('66.7%')
    await expect(kpis).toContainText('3')
    await expect(page.getByTestId(`library-usage-top-${libraryId}`)).toContainText(`${marker}-A`)
    await expect(page.getByTestId(`library-usage-top-${libraryId}`)).toContainText('Resistor 10k 1%')
    await expect(page.getByTestId(`library-usage-unused-${libraryId}`)).toContainText(`${marker}-C`)
    await expect(page.getByTestId(`library-usage-unused-${libraryId}`)).not.toContainText(`${marker}-A`)
    await expect(page.getByTestId(`library-usage-scope-${libraryId}`)).toContainText(/客户范围|all/)
  })
})
