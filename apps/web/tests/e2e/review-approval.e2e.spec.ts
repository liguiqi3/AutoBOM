import { expect, test, type Browser, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'
import { seedTestUser } from '../helpers/seedUser'
import { getDbPool } from '../../src/lib/db/pool'
import { ensureDefaultRuleVersion } from '../../src/modules/matching/services/simpleMatcher'
import config from '../../src/payload.config.js'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 四眼审批（平台蓝图 9.4、阶段 3-5，清单 N3-04）：复核完成后申请审批 → 另一位没参与复核的人驳回（要写原因）→
// 重新申请 → 通过 → 导出放行；结论一改审批作废、导出又被挡住；队列的「待我审批」只给能审批的人看。
// 用例串行、前后依赖。自建的账号、角色、物料、客户按 ID 清理；BOM 的版本标识以 e2e-bom- 开头，收尾时一并清掉
test.describe('四眼审批', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const ids = { customer: '', role: '', reviewer: '', approver: '', material: '', bom: '', run: '', r1: '', r2: '', candidate: '', conversionFile: '' }
  const emailOf = (name: string) => `e2e-apv-${marker}-${name}@autobom.test`
  const label = `e2e-bom-apv-${marker}`
  let payload: Payload

  const session = async (browser: Browser, email: string) => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    return context
  }
  const approvalBar = (page: Page) => page.getByTestId('approval-bar')
  const approvalPost = (page: Page) => page.waitForResponse((response) => response.url().endsWith(`/api/bom/${ids.bom}/review-approval`) && response.request().method() === 'POST')
  const rowsOf = (page: Page) => page.locator('.rw-table tbody tr:not(.rw-empty-row)')

  test.beforeAll(async () => {
    await seedTestUser()
    payload = await getPayload({ config })
    // 要求交付前审批的客户
    ids.customer = String(
      (await payload.create({ collection: 'customers', data: { name: `E2E 审批客户 ${marker}`, code: `E2E-APV-${marker}`, status: 'active', reviewApprovalRequired: true }, overrideAccess: true })).id,
    )
    // 只审批不复核的账号：有「复核：四眼审批」与「BOM：查看」
    ids.role = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `E2E 审批人 ${marker}`, code: `e2e-apv-${marker}`, permissions: ['bom.read', 'review.approve'], dataScope: 'all', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    const addUser = async (email: string, role: string) =>
      String((await payload.create({ collection: 'users', data: { email, password: PASSWORD, role, status: 'active', _verified: true }, overrideAccess: true })).id)
    ids.reviewer = await addUser(emailOf('reviewer'), await roleId(payload, 'engineer'))
    ids.approver = await addUser(emailOf('approver'), ids.role)
    ids.material = String((await payload.create({ collection: 'materials', data: { materialCode: `E2E-APV-${marker}`, normalizedName: `E2E 审批物料 ${marker}` }, overrideAccess: true })).id)
    const stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${label}.xlsx`, originalFilename: `${label}.xlsx`, size: 128, sha256: label, storageKey: `e2e/${label}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    // 一份「转化结果」文件记录（对象存储里没有实体）：下载接口在审批没通过时应当在读对象之前就拒绝
    ids.conversionFile = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${label}-out.xlsx`, originalFilename: `${label}-out.xlsx`, size: 128, sha256: `${label}-out`, storageKey: `e2e/${label}-out.xlsx`, bucket: 'autobom', sourceType: 'export' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (await payload.create({ collection: 'bom-files', data: { file: stored, customer: ids.customer, versionLabel: label, hash: label, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    ids.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString(), stats: { conversionFile: ids.conversionFile } },
          overrideAccess: true,
        })
      ).id,
    )
    for (const [index, key] of ['r1', 'r2'].entries()) {
      ids[key as 'r1' | 'r2'] = String(
        (
          await payload.create({
            collection: 'bom-rows',
            data: { bomFile: ids.bom, customer: ids.customer, rowNo: index + 1, rawData: { label }, refdes: `APV${index + 1}`, description: `E2E 审批占位行 ${marker}`, currentStatus: 'matched' },
            overrideAccess: true,
          })
        ).id,
      )
    }
    ids.candidate = String(
      (
        await payload.create({
          collection: 'matching-candidates',
          data: { matchingRun: ids.run, bomRow: ids.r1, customer: ids.customer, material: ids.material, rank: 1, score: 90, reviewStatus: 'pending', isSelected: false },
          overrideAccess: true,
        })
      ).id,
    )
  })

  test.afterAll(async () => {
    const pool = getDbPool()
    const users = [ids.reviewer, ids.approver].filter(Boolean)
    const targets = [...users, ids.role, ids.material, ids.customer, ids.bom, ids.run, ids.r1, ids.r2, ids.candidate, ids.conversionFile].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [users, targets])
    await pool.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [users])
    await pool.query('DELETE FROM matching_candidates WHERE id = $1::uuid', [ids.candidate])
    await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [[ids.r1, ids.r2].filter(Boolean)])
    await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [[ids.r1, ids.r2].filter(Boolean)])
    await pool.query('DELETE FROM matching_runs WHERE id = $1::uuid', [ids.run])
    await pool.query('DELETE FROM bom_files WHERE id = $1::uuid', [ids.bom])
    await pool.query("DELETE FROM stored_files WHERE id = $1::uuid OR storage_key = $2", [ids.conversionFile, `e2e/${label}.xlsx`])
    await pool.query('DELETE FROM materials WHERE id = $1::uuid', [ids.material])
    for (const id of users) await pool.query('DELETE FROM users WHERE id = $1::uuid', [id])
    await pool.query('DELETE FROM roles WHERE id = $1::uuid', [ids.role])
    await pool.query('DELETE FROM customers WHERE id = $1::uuid', [ids.customer])
  })

  const settled = { timeout: 30_000 }

  test('复核员：审批条说明要申请；复核完成 → 申请审批；导出与下载被挡住', async ({ browser }) => {
    const reviewer = await session(browser, emailOf('reviewer'))
    const page = await reviewer.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}`)
    await expect(page.locator('main h1')).toHaveText('复核台', settled)
    const bar = approvalBar(page)
    await expect(bar).toHaveAttribute('data-status', 'not_required', settled)
    await expect(bar).toContainText('复核完成后需要申请审批', settled)
    // 还没做完：没有「申请审批」按钮；导出按钮被挡住并说明原因
    await expect(page.getByTestId('approval-request')).toHaveCount(0)
    const exportButton = page.getByRole('button', { name: /生成导出|导出/ }).first()
    await expect(exportButton).toBeDisabled(settled)
    await expect(exportButton).toHaveAttribute('title', /第二人审批/, settled)

    // 复核没完成时直接调接口也申请不了
    const early = await reviewer.request.post(`${serverURL}/api/bom/${ids.bom}/review-approval`, { data: { action: 'request' } })
    expect(early.status()).toBe(422)

    // 做完两行：先点第 1 行等它切到 is-active（第 0 行服务端渲染时默认就是 is-active，点第 1 行才能确认客户端已接管），再切回第 0 行按 1 / I
    await rowsOf(page).nth(1).click()
    await expect(rowsOf(page).nth(1)).toHaveClass(/is-active/, settled)
    await rowsOf(page).nth(0).click()
    await expect(rowsOf(page).nth(0)).toHaveClass(/is-active/, settled)
    await page.keyboard.press('1')
    await expect(rowsOf(page)).toHaveCount(1, settled)
    await rowsOf(page).nth(0).click()
    await page.keyboard.press('i')
    await expect(rowsOf(page)).toHaveCount(0, settled)

    // 申请审批：之后状态是待审批，申请人自己不能审批（原因显示出来）
    await expect(page.getByTestId('approval-request')).toBeVisible(settled)
    const requested = await Promise.all([approvalPost(page), page.getByTestId('approval-request').click()])
    expect(requested[0].status()).toBe(200)
    await expect(bar).toHaveAttribute('data-status', 'pending', settled)
    await expect(bar).toContainText(emailOf('reviewer').split('@')[0], settled)
    await expect(bar).toContainText('申请审批的人不能自己审批', settled)
    await expect(page.getByTestId('approval-approve')).toHaveCount(0)

    // 导出接口与转化结果的下载都被挡住
    const exportCall = await reviewer.request.post(`${serverURL}/api/bom/${ids.bom}/export`)
    expect(exportCall.status()).toBe(403)
    expect(await exportCall.text()).toContain('第二人审批')
    const download = await reviewer.request.get(`${serverURL}/api/stored-files/${ids.conversionFile}/download`)
    expect(download.status()).toBe(403)
    await reviewer.close()
  })

  test('审批人：队列的「待我审批」里看得到；驳回要写原因，复核员收到通知', async ({ browser }) => {
    const approver = await session(browser, emailOf('approver'))
    const page = await approver.newPage()
    await page.goto(`${serverURL}/review?status=approval`)
    await expect(page.locator('main h1')).toHaveText('复核队列', settled)
    const row = page.locator('tbody tr').filter({ hasText: label })
    await expect(row).toHaveCount(1, settled)
    await expect(row).toContainText('待审批', settled)

    await page.goto(`${serverURL}/review/${ids.bom}`)
    const bar = approvalBar(page)
    await expect(bar).toHaveAttribute('data-status', 'pending', settled)
    await expect(page.getByTestId('approval-approve')).toBeVisible(settled)
    // 驳回：对话框里不写原因不能提交
    await page.getByTestId('approval-reject').click()
    const note = page.getByTestId('approval-reject-note')
    await expect(note).toBeVisible(settled)
    await expect(page.getByTestId('approval-reject-submit')).toBeDisabled(settled)
    await note.fill('APV2 的物料与客户要求不符，请核对')
    const rejected = await Promise.all([approvalPost(page), page.getByTestId('approval-reject-submit').click()])
    expect(rejected[0].status()).toBe(200)
    await expect(bar).toHaveAttribute('data-status', 'rejected', settled)
    await expect(bar).toContainText('APV2 的物料与客户要求不符，请核对', settled)
    // 审批人（只审批不复核）在队列的「待我审批」里不再看到这份 BOM
    await page.goto(`${serverURL}/review?status=approval`)
    await expect(page.locator('tbody tr').filter({ hasText: label })).toHaveCount(0, settled)
    await approver.close()

    // 复核员收到带原因的通知；点开直达复核台
    const reviewer = await session(browser, emailOf('reviewer'))
    const inbox = await reviewer.newPage()
    await inbox.goto(`${serverURL}/notifications`)
    await expect(inbox.locator('main').getByText('审批被驳回', { exact: false }).first()).toBeVisible(settled)
    await inbox.goto(`${serverURL}/review?status=approval`)
    // 没有「复核：四眼审批」之外……物料工程师其实有这个权限点，但他是申请人，所以看不到
    await expect(inbox.locator('tbody tr').filter({ hasText: label })).toHaveCount(0, settled)
    await reviewer.close()
  })

  test('重新申请 → 通过 → 导出放行；结论一改审批作废、导出又被挡住', async ({ browser }) => {
    const reviewer = await session(browser, emailOf('reviewer'))
    const page = await reviewer.newPage()
    await page.goto(`${serverURL}/review/${ids.bom}?view=all`)
    await expect(approvalBar(page)).toHaveAttribute('data-status', 'rejected', settled)
    const requested = await Promise.all([approvalPost(page), page.getByTestId('approval-request').click()])
    expect(requested[0].status()).toBe(200)
    await expect(approvalBar(page)).toHaveAttribute('data-status', 'pending', settled)
    await reviewer.close()

    const approver = await session(browser, emailOf('approver'))
    const decide = await approver.newPage()
    await decide.goto(`${serverURL}/review/${ids.bom}`)
    await expect(approvalBar(decide)).toHaveAttribute('data-status', 'pending', settled)
    const approved = await Promise.all([approvalPost(decide), decide.getByTestId('approval-approve').click()])
    expect(approved[0].status()).toBe(200)
    await expect(approvalBar(decide)).toHaveAttribute('data-status', 'approved', settled)
    await decide.goto(`${serverURL}/review?status=approval`)
    await expect(decide.locator('tbody tr').filter({ hasText: label })).toHaveCount(0, settled)
    await approver.close()

    // 复核员：审批已通过，导出接口放行
    const again = await session(browser, emailOf('reviewer'))
    const work = await again.newPage()
    await work.goto(`${serverURL}/review/${ids.bom}?view=all`)
    await expect(approvalBar(work)).toHaveAttribute('data-status', 'approved', settled)
    const exportCall = await again.request.post(`${serverURL}/api/bom/${ids.bom}/export`)
    expect(exportCall.status()).toBe(200)

    // 结论一改（重新打开 APV2），审批作废，导出又被挡住
    await work.goto(`${serverURL}/review/${ids.bom}?view=all`)
    await rowsOf(work).filter({ hasText: 'APV2' }).click()
    await expect(rowsOf(work).filter({ hasText: 'APV2' })).toHaveClass(/is-active/, settled)
    await rowsOf(work).filter({ hasText: 'APV2' }).click()
    await work.keyboard.press('o')
    await expect(approvalBar(work)).toHaveAttribute('data-status', 'not_required', settled)
    const blocked = await again.request.post(`${serverURL}/api/bom/${ids.bom}/export`)
    expect(blocked.status()).toBe(403)
    await again.close()
  })
})
