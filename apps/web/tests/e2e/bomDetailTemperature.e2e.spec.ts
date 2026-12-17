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

// 第 155 节：BOM 详情页候选的得分构成摘要在行上写了介质时列出温度特性（行上的介质对库里的），排在容值后面；
// 行上没写介质的行不列这一项。这一行是组件内部的函数拼出来的，单元用例够不着，由这条端到端用例守着。
// 两行电容对同一只料：C1 的提示里写着介质 X7R，C2 没写。
test.describe('BOM 详情页候选的得分构成摘要列出温度特性', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { customer: '', engineer: '', material: '', parameter: '', stored: '', bom: '', rowDielectric: '', rowPlain: '', runId: '' }
  const email = `e2e-temp-${marker}@autobom.test`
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
      (await payload.create({ collection: 'customers', data: { name: `E2E 温度特性客户 ${marker}`, code: `E2E-TC-${marker}`, status: 'active' }, overrideAccess: true })).id,
    )
    ids.engineer = String(
      (
        await payload.create({
          collection: 'users',
          data: { email, username: `e2e-temp-${marker}`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
          overrideAccess: true,
        })
      ).id,
    )
    ids.material = String(
      (
        await payload.create({
          collection: 'materials',
          data: {
            materialCode: `E2E-TC-M-${marker}`,
            normalizedName: '贴片陶瓷电容 100nF 50V X7R 0603',
            manufacturer: '示例电子',
            manufacturerPN: `E2E-TC-PN-${marker}`,
            category: '贴片陶瓷电容器',
            defaultPackage: '0603',
            lifecycleStatus: 'active',
            isActive: true,
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.parameter = String(
      (
        await payload.create({
          collection: 'material-parameters',
          data: { material: ids.material, category: '贴片陶瓷电容器', package: '0603', capacitance: '0.100000000uf', voltage: '50.0000VDC', tolerance: '0.100000', temperature: 'X7R' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: {
            filename: `e2e-tc-${marker}.xlsx`,
            originalFilename: `e2e-tc-${marker}.xlsx`,
            size: 64,
            sha256: `tc-${marker}`,
            storageKey: `e2e/tc/${marker}.xlsx`,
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
          data: { file: ids.stored, customer: ids.customer, versionLabel: `e2e-tc-${marker}.xlsx`, hash: `tc-${marker}`, parseStatus: 'completed', rowCount: 2 },
          overrideAccess: true,
        })
      ).id,
    )
    // 与导入器写出来的提示同一个写法
    const hints = { category: '电容类', package: '0603', capacitance: '0.100000000uf', voltage: '50.0000VDC', tolerance: '0.100000' }
    ids.rowDielectric = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: {
            bomFile: ids.bom,
            customer: ids.customer,
            rowNo: 1,
            refdes: 'C1',
            packageRaw: '0603',
            description: '贴片电容 100nF 50V X7R 0603',
            qty: 5,
            currentStatus: 'unprocessed',
            rawData: {},
            normalizedData: { parameterHints: { ...hints, temperatureCharacteristic: 'X7R' }, manufacturerPNs: [] },
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.rowPlain = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: {
            bomFile: ids.bom,
            customer: ids.customer,
            rowNo: 2,
            refdes: 'C2',
            packageRaw: '0603',
            description: '贴片电容 100nF 50V 0603',
            qty: 5,
            currentStatus: 'unprocessed',
            rawData: {},
            normalizedData: { parameterHints: hints, manufacturerPNs: [] },
          },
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
      const rows = [ids.rowDielectric, ids.rowPlain].filter(Boolean)
      if (rows.length > 0) await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      if (ids.bom) await client.query('DELETE FROM bom_files WHERE id = $1', [ids.bom])
      if (ids.stored) await client.query('DELETE FROM stored_files WHERE id = $1', [ids.stored])
      if (ids.parameter) await client.query('DELETE FROM material_parameters WHERE id = $1', [ids.parameter])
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

  test('写了介质的行列出温度特性，没写介质的不列', async ({ browser }) => {
    const context = await session(browser)
    const page = await context.newPage()

    await page.goto(`${serverURL}/bom/${ids.bom}`, { waitUntil: 'networkidle' })
    await page.getByRole('tab', { name: /候选料/ }).click()
    // 候选表按 BOM 行分组：行头带着位号（tr.cand-group），后面紧跟这一行的候选
    const candidateOf = (refdes: string) => page.locator('tr.cand-group', { hasText: refdes }).locator('xpath=following-sibling::tr[1]')
    const breakdownOf = async (refdes: string) => {
      await expect(candidateOf(refdes), `CANDIDATE_OF_${refdes}`).toContainText(`E2E-TC-M-${marker}`)
      await candidateOf(refdes).locator('summary').click()
      return candidateOf(refdes).locator('ul.candidate-breakdown li.mono').allTextContents()
    }
    // 写了介质：库里的介质对得上，算一项命中的关参数；摘要在容值后面列出它（行上的介质对库里的）
    const withDielectric = await breakdownOf('C1')
    expect(withDielectric[0], 'C1_MATCHED').toBe('关参命中：5/5')
    expect(withDielectric).toContain('温度特性：X7R / X7R')
    expect(withDielectric.indexOf('温度特性：X7R / X7R'), 'C1_TEMPERATURE_AFTER_CAPACITANCE').toBe(withDielectric.findIndex((item) => item.startsWith('容值')) + 1)
    // 没写介质：库里记着的介质不参与这一行的匹配，摘要不列这一项
    const withoutDielectric = await breakdownOf('C2')
    expect(withoutDielectric[0], 'C2_MATCHED').toBe('关参命中：4/4')
    expect(withoutDielectric.some((item) => item.includes('温度特性')), 'C2_NO_TEMPERATURE').toBe(false)
    expect(withoutDielectric.some((item) => item.startsWith('容值'))).toBe(true)

    await context.close()
  })
})
