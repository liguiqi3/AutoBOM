import { expect, test, type Browser } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { lockTeardown } from '../helpers/teardownLock'
import { getDbPool } from '../../src/lib/db/pool'
import { runMatchingForBomFile } from '../../src/modules/matching'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// N4-02 置信分级、结构化依据与未匹配原因 E2E：
// 1. 匹配运行详情页展示置信汇总卡片、未匹配原因分布与 Top1 置信徽标；
// 2. 复核台展示行级置信徽标、候选表置信列与未匹配行的原因提示；
// 3. BOM 详情页候选页签展示置信徽标与结构化依据展开。
test.describe('置信分级与未匹配原因可视化（N4-02）', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { customer: '', engineer: '', material: '', stored: '', bom: '', rowHit: '', rowMiss: '', runId: '' }
  const email = `e2e-conf-${marker}@autobom.test`
  let payload: Payload

  const session = async (browser: Browser) => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const res = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(res.ok(), `login as ${email}`).toBe(true)
    return context
  }

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    ids.customer = String(
      (await payload.create({ collection: 'customers', data: { name: `E2E 置信客户 ${marker}`, code: `E2E-CF-${marker}`, status: 'active' }, overrideAccess: true })).id,
    )
    ids.engineer = String(
      (
        await payload.create({
          collection: 'users',
          data: { email, username: `e2e-conf-${marker}`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
          overrideAccess: true,
        })
      ).id,
    )
    const pn = `E2E-CONF-PN-${marker}`
    ids.material = String(
      (
        await payload.create({
          collection: 'materials',
          data: {
            materialCode: `E2E-CF-M-${marker}`,
            normalizedName: '贴片电阻 10K 0603',
            manufacturer: 'YAGEO',
            manufacturerPN: pn,
            category: '电阻',
            defaultPackage: '0603',
            lifecycleStatus: 'active',
            isActive: true,
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: {
            filename: `e2e-cf-${marker}.xlsx`,
            originalFilename: `e2e-cf-${marker}.xlsx`,
            size: 64,
            sha256: `cf-${marker}`,
            storageKey: `e2e/cf-${marker}.xlsx`,
            bucket: 'autobom',
            sourceType: 'bom',
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (
        await payload.create({
          collection: 'bom-files',
          data: { file: ids.stored, customer: ids.customer, versionLabel: `e2e-cf-${marker}.xlsx`, hash: `cf-${marker}`, parseStatus: 'completed', rowCount: 2 },
          overrideAccess: true,
        })
      ).id,
    )
    ids.rowHit = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: { bomFile: ids.bom, customer: ids.customer, rowNo: 1, refdes: 'R1', manufacturerPN: pn, packageRaw: '0603', description: '贴片电阻 10K 0603', qty: 5, currentStatus: 'unprocessed', rawData: {} },
          overrideAccess: true,
        })
      ).id,
    )
    ids.rowMiss = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: { bomFile: ids.bom, customer: ids.customer, rowNo: 2, refdes: 'U7', manufacturerPN: `MISSING-PN-${marker}`, description: '未知IC', qty: 1, currentStatus: 'unprocessed', rawData: {} },
          overrideAccess: true,
        })
      ).id,
    )
    const outcome = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.customer, triggeredBy: ids.engineer })
    ids.runId = outcome.matchingRunId
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      if (ids.runId) {
        await client.query('DELETE FROM matching_candidates WHERE matching_run_id = $1', [ids.runId])
        await client.query('DELETE FROM matching_runs WHERE id = $1', [ids.runId])
      }
      const rows = [ids.rowHit, ids.rowMiss].filter(Boolean)
      if (rows.length > 0) await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      if (ids.bom) await client.query('DELETE FROM bom_files WHERE id = $1', [ids.bom])
      if (ids.stored) await client.query('DELETE FROM stored_files WHERE id = $1', [ids.stored])
      if (ids.material) await client.query('DELETE FROM materials WHERE id = $1', [ids.material])
      if (ids.engineer) await client.query('DELETE FROM users WHERE id = $1', [ids.engineer])
      if (ids.customer) await client.query('DELETE FROM customers WHERE id = $1', [ids.customer])
      await client.query('COMMIT')
    } catch {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  })

  test('运行详情、复核台与 BOM 详情三处均准确呈现置信分级、依据与未匹配原因', async ({ browser }) => {
    const context = await session(browser)
    const page = await context.newPage()

    // 1. 匹配运行详情页
    await page.goto(`${serverURL}/matching-runs/${ids.runId}`, { waitUntil: 'networkidle' })
    const confPanel = page.getByTestId('run-confidence-panel')
    await expect(confPanel).toBeVisible()
    await expect(confPanel.getByTestId('unmatched-reason-row')).toContainText('库中无此料号')
    await expect(page.getByTestId('confidence-high').first()).toContainText('高置信')

    // 2. 复核台：先看命中行 R1 的候选置信，再点未匹配行 U7 看未匹配原因建议，最后切换「低置信优先」排序
    await page.goto(`${serverURL}/review/${ids.bom}?view=all`, { waitUntil: 'networkidle' })
    await page.locator(`#rw-row-${ids.rowHit}`).click()
    await expect(page.getByTestId('rw-confidence-high').first()).toContainText('高置信')
    await page.locator(`#rw-row-${ids.rowMiss}`).click()
    await expect(page.getByTestId('rw-unmatched-reason')).toContainText('库中无此料号')
    await page.getByTestId('rw-sort-confidence').click()
    await expect(page.locator('.rw-table tbody tr').first()).toHaveAttribute('id', `rw-row-${ids.rowMiss}`)

    // 3. BOM 详情页候选页签
    await page.goto(`${serverURL}/bom/${ids.bom}`, { waitUntil: 'networkidle' })
    await page.getByRole('tab', { name: /候选料/ }).click()
    await expect(page.getByTestId('bom-confidence-high').first()).toContainText('高置信')

    await context.close()
  })
})
