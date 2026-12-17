import { expect, test, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { login } from '../helpers/login'
import { seedDraft } from '../helpers/seedDraftVersion'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'
import { ensureDefaultRuleVersion } from '../../src/modules/matching'
import { getDbPool } from '../../src/lib/db/pool'
import { readSystemSettings } from '../../src/lib/settings'
import config from '../../src/payload.config.js'

const base = 'http://localhost:3000'

// 发布前仿真与发布门槛（清单第 139 节）的后台界面，生产模式下连着 Worker 跑：
// 1. 规则版本页发起仿真 → Worker 跑完 → 弹窗显示匹配率并给出仿真记录的入口 → 生命周期条显示最近一次仿真与门槛状态；
//    弹窗里另有「真值表核对」（清单第 140 节）：两边各核对一遍，对不上的行列出前面一批，能点回 BOM 的那一行；
// 2. 打开门槛之后，没有仿真的草稿发布被拦：确认框说清拦在哪里，原因写得太短不行，写够了才能越过，版本上留下越过标记与审计；
// 3. 流转接口对越过原因的长度把关（超过 500 个字按请求参数不合法拒绝），不动版本。
// 门槛是全局设置：用例打开它，做完改回原来的值。样本 BOM、草稿版本、真值记录都是用例自己建的，收尾按 ID 清理
test.describe('Pre-publish simulation & publish gate', () => {
  test.describe.configure({ mode: 'serial' })
  let payload: Payload
  let page: Page
  const marker = Date.now().toString(36)
  const bomLabel = `e2e-bom-sim-${marker}.xlsx`
  const ids = { customer: '', stored: '', bom: '', row: '', simulated: '', gated: '', truth: '' }
  let gateBefore: boolean | undefined

  const versionStatus = async (id: string) => {
    const doc = (await payload.findByID({ collection: 'rule-versions', id, depth: 0, overrideAccess: true })) as { status: string; publishGateOverridden: boolean; publishGateReason: string | null }
    return doc
  }

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    payload = await getPayload({ config })
    // 没有已发布版本时仿真无从比起：先确保库里有系统初始版本
    await ensureDefaultRuleVersion(payload)
    const created = async (collection: 'customers' | 'stored-files' | 'bom-files' | 'bom-rows' | 'truth-records', data: Record<string, unknown>) =>
      String((await payload.create({ collection, data, overrideAccess: true } as never)).id)
    ids.customer = await created('customers', { name: `E2E 仿真客户 ${marker}`, code: `E2E-SIM-${marker}`, status: 'active' })
    ids.stored = await created('stored-files', {
      filename: bomLabel,
      originalFilename: bomLabel,
      size: 64,
      sha256: `e2e-sim-${marker}`,
      storageKey: `int/e2e-sim-${marker}.xlsx`,
      bucket: 'autobom',
      sourceType: 'bom',
    })
    ids.bom = await created('bom-files', { file: ids.stored, customer: ids.customer, versionLabel: bomLabel, hash: `hash-e2e-sim-${marker}`, parseStatus: 'completed', rowCount: 1 })
    // 一行查不到任何候选的 BOM 行（没有料号，提示只有类别与封装）：两个版本的匹配率都是 0
    ids.row = await created('bom-rows', {
      bomFile: ids.bom,
      customer: ids.customer,
      rowNo: 1,
      refdes: 'R1',
      description: '贴片电阻 0603',
      packageRaw: '0603',
      qty: 1,
      currentStatus: 'unprocessed',
      rawData: {},
      normalizedData: {},
    })
    // 这个客户的一条真值记录（只给了类别，没有期望物料——不会因此多出候选）：拿真值表核对时 R1 命中却没有候选，
    // 两个版本都列进「与真值表对不上」
    ids.truth = await created('truth-records', { customer: ids.customer, refdesPattern: '^R1$', category: '电阻', package: '0603' })
    ids.simulated = await seedDraft({ complete: true })
    ids.gated = await seedDraft({ complete: true })
    gateBefore = (await readSystemSettings(payload, { fresh: true })).ruleSimulationGateEnabled

    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    // 后台语言钉成英文：下面按英文文案断言
    await context.addCookies([{ name: 'payload-lng', value: 'en', url: base }])
  })

  test.afterAll(async () => {
    if (gateBefore !== undefined && payload) {
      await payload.updateGlobal({ slug: 'system-settings', data: { ruleSimulationGateEnabled: gateBefore }, overrideAccess: true })
    }
    // 两份草稿都是本用例建的。越过门槛发布出去的那一份已不是草稿，集合不许删（已发布的版本承载追溯）：
    // 按 ID 连同它的规则与指向它的审计一起清掉，不让一次用例改变这座库运行采用的版本
    const client = await getDbPool().connect()
    const targets = [ids.simulated, ids.gated, ids.bom, ids.row, ids.stored, ids.customer, ids.truth]
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [targets])
      await client.query('DELETE FROM rule_simulation_rows WHERE simulation_id IN (SELECT id FROM rule_simulations WHERE draft_version_id = ANY($1::uuid[]))', [[ids.simulated, ids.gated]])
      await client.query('DELETE FROM rule_simulations WHERE draft_version_id = ANY($1::uuid[])', [[ids.simulated, ids.gated]])
      for (const table of ['classification_rules', 'package_rules', 'regex_patterns']) {
        await client.query(`DELETE FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [[ids.simulated, ids.gated]])
      }
      await client.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [[ids.simulated, ids.gated]])
      await client.query('DELETE FROM truth_records WHERE id = ANY($1::uuid[])', [[ids.truth]])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [[ids.row]])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [[ids.bom]])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[ids.stored]])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customer]])
      await client.query('COMMIT')
    } catch {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
    await cleanupTestUser()
  })

  test('a simulation started from the rule version page is run by the worker, leaves a record and shows up in the lifecycle bar', async () => {
    await page.goto(`${base}/admin/collections/rule-versions/${ids.simulated}`)
    const bar = page.locator('.ab-life')
    await expect(bar).toBeVisible()
    // 三类规则齐全的草稿：处境说明是「可以发布」
    await expect(bar.locator('.ab-life__note')).toHaveText('Candidate: ready to publish')
    await bar.getByTestId('simulate-open').click()
    const dialog = page.locator('.ab-simulate')
    await expect(dialog.getByRole('heading')).toHaveText('Simulate this draft against the live version')
    // 自选样本：只选本用例的那一份 BOM（「最近三份」会随库里别的用例留下的 BOM 变）
    await dialog.getByTestId('simulate-source-custom').check()
    await dialog.getByTestId('simulate-picks').locator('label', { hasText: bomLabel }).locator('input').check()
    await dialog.getByTestId('simulate-run').click()

    // Worker 跑完回填：弹窗显示两边的匹配率与变化，两个版本结果一致，给出仿真记录的入口
    const rate = dialog.getByTestId('simulate-rate')
    await expect(rate).toBeVisible({ timeout: 90_000 })
    await expect(rate).toHaveText('Match rate 0.00% → 0.00% (+0.00)')
    await expect(dialog.getByTestId('simulate-gate')).toHaveText('Gate passed: the match rate did not drop more than allowed.')
    await expect(dialog.getByText('Rows compared: 1 · gained 0 · lost 0 · top pick changed 0 · score changed 0 · unchanged 1')).toBeVisible()
    await expect(dialog.getByText('Both versions produce identical row-level results.')).toBeVisible()
    await expect(dialog.locator('a', { hasText: 'Simulation record' })).toHaveAttribute('href', /\/admin\/collections\/rule-simulations\/[0-9a-f-]+$/)
    // 没有差异行，就不该有逐行差异的入口
    await expect(dialog.locator('a', { hasText: 'Row differences' })).toHaveCount(0)

    // 真值表核对：真值表里有 R1（类别电阻），R1 命中却没有候选。两边各一行计数，对不上的行列出这一行：
    // 位号、真值表说了什么、两边的结果，另有通向 BOM 那一行与全部对不上的行的两个入口
    const truth = dialog.getByTestId('simulate-truth')
    await expect(truth).toBeVisible()
    await expect(truth).toContainText('Rows hit by the truth table (refdes matches): 1; of them checkable: 1.')
    const counted = 'Agree 0 · Top pick is not the expected material 0 · Category conflict 0 · No candidate 1 · Cannot be checked 0'
    await expect(truth).toContainText(`Baseline: ${counted}`)
    await expect(truth).toContainText(`Draft: ${counted}`)
    await expect(truth).not.toContainText('Both versions agree with the truth table.')
    await expect(truth.locator('.ab-simulate__truth-rows li')).toHaveCount(1)
    const listed = truth.locator('.ab-simulate__truth-rows li').first()
    await expect(listed).toContainText('#1')
    await expect(listed).toContainText('R1')
    await expect(listed).toContainText('Category 电阻')
    await expect(listed).toContainText('Baseline: No candidate')
    await expect(listed).toContainText('Draft: No candidate')
    await expect(listed.locator('a', { hasText: 'Open in BOM' })).toHaveAttribute('href', `/bom/${ids.bom}?row=${ids.row}`)
    // 全部对不上的行在「仿真逐行差异」里按差异类型筛出来看
    await expect(dialog.locator('a', { hasText: 'View all mismatching rows (1)' })).toHaveAttribute(
      'href',
      /\/admin\/collections\/rule-simulation-rows\?where\[simulation\]\[equals\]=[0-9a-f-]+&where\[kind\]\[equals\]=truth_mismatch$/,
    )
    await dialog.locator('.confirmation-modal__controls').getByRole('button', { name: 'Close', exact: true }).click()

    // 记录留档：状态、行数
    const records = await payload.find({ collection: 'rule-simulations', where: { draftVersion: { equals: ids.simulated } }, depth: 0, overrideAccess: true })
    expect(records.totalDocs).toBe(1)
    expect(records.docs[0]).toMatchObject({ status: 'completed', sampleSource: 'custom', rowCount: 1 })
    expect((records.docs[0].samples as unknown as Array<{ bomFileId: string; comparedRows: number }>)).toEqual([expect.objectContaining({ bomFileId: ids.bom, comparedRows: 1 })])
    // 真值核对的汇总在记录上；对不上的那一行在「仿真逐行差异」里（差异类型是与真值表对不上），记着真值记录说的类别
    expect((records.docs[0].summary as unknown as { truthCheck: Record<string, unknown> }).truthCheck).toMatchObject({
      expected: 1,
      uncheckable: 0,
      total: 1,
      storedRows: 1,
      consistent: { baseline: 0, candidate: 0 },
      counts: { baseline: { no_candidate: 1 }, candidate: { no_candidate: 1 } },
    })
    const truthRows = await payload.find({
      collection: 'rule-simulation-rows',
      where: { and: [{ simulation: { equals: records.docs[0].id } }, { kind: { equals: 'truth_mismatch' } }] },
      depth: 0,
      overrideAccess: true,
    })
    expect(truthRows.docs[0]).toMatchObject({ rowNo: 1, refdes: 'R1', truth: { category: '电阻', expectedMaterial: null } })

    // 生命周期条：最近一次仿真的结论、指向记录的入口，以及门槛状态（默认没开）
    await page.reload()
    const latest = bar.getByTestId('simulation-latest')
    await expect(latest).toBeVisible()
    await expect(latest).toContainText('Latest simulation: Match rate 0.00% → 0.00% (+0.00), 0 lost, 0 top pick changed')
    await expect(latest.locator('a', { hasText: 'Simulation record' })).toHaveAttribute('href', /\/admin\/collections\/rule-simulations\/[0-9a-f-]+$/)
    await expect(bar.getByTestId('simulation-gate')).toHaveText('The publish gate is off; simulations are for reference only.')

    // 从真值核对点回 BOM：BOM 详情定位并高亮 R1（没有候选的行停在原始行页签）
    await page.goto(`${base}/bom/${ids.bom}?row=${ids.row}`)
    const focused = page.locator(`#bom-row-${ids.row}`)
    await expect(focused).toBeVisible()
    await expect(focused).toHaveClass(/row-focused/)
    await expect(focused).toContainText('R1')
  })

  test('with the gate on, a draft without a simulation cannot be published unless a proper reason is given; the override is recorded', async () => {
    await payload.updateGlobal({ slug: 'system-settings', data: { ruleSimulationGateEnabled: true }, overrideAccess: true })
    await page.goto(`${base}/admin/collections/rule-versions/${ids.gated}`)
    const bar = page.locator('.ab-life')
    const gate = bar.getByTestId('simulation-gate')
    await expect(gate).toContainText('Publish gate not passed: Run a simulation before publishing')
    // 仿真门槛没过时发布按钮照常可点：拦在哪里写在确认框里
    await bar.getByRole('button', { name: 'Publish', exact: true }).click()
    const modal = page.locator('.ab-confirm__override-modal')
    const reason = modal.getByTestId('confirm-override-reason')
    await expect(reason).toBeVisible()
    await expect(modal.locator('.ab-confirm__blocked')).toHaveText(
      'Run a simulation before publishing: there is none that covers the current rules (none was run, or the rules changed after the last one).',
    )
    const confirm = modal.getByRole('button', { name: 'Publish', exact: true })

    // 原因太短：不发请求，框不关、已经写的原因留着，框里说清要写够字；版本还是草稿
    await reason.fill('ok')
    await confirm.click()
    await expect(modal.locator('.ab-confirm__error')).toHaveText('A reason is required to override the publish gate (5 to 500 characters).')
    await expect(reason).toHaveValue('ok')
    expect((await versionStatus(ids.gated)).status).toBe('draft')

    // 写够了原因：发布成功，确认框关掉，版本上留下「越过」与原因，另有一条审计
    const text = '客户已书面确认，这一版规则可以先上线。'
    await reason.fill(text)
    await confirm.click()
    await expect(modal).toBeHidden()
    await expect(bar.getByTestId('simulation-overridden')).toBeVisible({ timeout: 30_000 })
    await expect(bar.getByTestId('simulation-overridden')).toContainText(`Published by overriding the simulation gate: ${text}`)
    expect(await versionStatus(ids.gated)).toMatchObject({ status: 'published', publishGateOverridden: true, publishGateReason: text })
    const audits = await payload.find({ collection: 'audit-logs', where: { and: [{ action: { equals: 'publish_gate_overridden' } }, { targetId: { equals: ids.gated } }] }, depth: 0, overrideAccess: true })
    expect(audits.totalDocs).toBe(1)
    expect(audits.docs[0].meta).toMatchObject({ reason: text })
    expect(audits.docs[0].afterData).toMatchObject({ problem: 'missing' })

    // 发布出去的这一份不再留在「运行采用的版本」上：归档
    const archived = await page.context().request.post(`${base}/api/rule-versions/${ids.gated}/transition`, { headers: { Origin: base }, data: { status: 'archived' } })
    expect(archived.status(), await archived.text()).toBe(200)
  })

  test('the transition API bounds the override reason: more than 500 characters is rejected as an invalid parameter and the version is untouched', async () => {
    const response = await page.context().request.post(`${base}/api/rule-versions/${ids.simulated}/transition`, {
      headers: { Origin: base },
      data: { status: 'published', overrideReason: 'a'.repeat(501) },
    })
    expect(response.status()).toBe(422)
    // 请求参数不合法的统一写法：带具体是哪个字段
    const body = (await response.json()) as { message?: string; details?: { fieldErrors?: Record<string, string[]> } }
    expect(body.details?.fieldErrors?.overrideReason?.[0]).toMatch(/500/)
    expect(await versionStatus(ids.simulated)).toMatchObject({ status: 'draft', publishGateOverridden: false })
  })
})
