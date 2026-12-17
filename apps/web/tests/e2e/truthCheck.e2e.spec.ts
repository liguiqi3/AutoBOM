import { expect, test, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { login } from '../helpers/login'
import { cleanupTestUser, seedTestUser, testUser } from '../helpers/seedUser'
import { ensureDefaultRuleVersion } from '../../src/modules/matching'
import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'

const base = 'http://localhost:3000'
const cjk = /[\u3400-\u9fff]/

// 拿真值表核对匹配结果（清单第 140 节）的工作台界面，生产模式下跑：
// 1. 「报表」的「真值表核对」页签按客户列出首选与真值表对不上的行，按类型筛；
// 2. 点「在 BOM 中查看」打开 BOM 详情并定位、高亮那一行：有候选的行打开候选页签，没有候选的行停在原始行页签；
//    不带定位参数打开时不高亮；
// 3. 英文模式下这个页签的界面文字不含中文（单元格里的类别、物料是数据）。
// 数据都是用例自己建的（客户、物料、真值记录、BOM 与行、匹配运行与排第一的候选），收尾按 ID 清理
test.describe('Truth-table check report & BOM row focus', () => {
  let payload: Payload
  let page: Page
  const marker = Date.now().toString(36)
  const ids = { customer: '', materialA: '', materialB: '', stored: '', bom: '', rowA: '', rowB: '', rowC: '', run: '', truthConflict: '', truthNoCandidate: '' }
  const rowIds: string[] = []
  const candidateIds: string[] = []
  const codeA = `E2E-TC-A-${marker}`

  test.beforeAll(async ({ browser }) => {
    await seedTestUser()
    payload = await getPayload({ config })
    type Seeded = 'customers' | 'materials' | 'stored-files' | 'bom-files' | 'bom-rows' | 'truth-records' | 'matching-runs' | 'matching-candidates'
    const created = async (collection: Seeded, data: Record<string, unknown>) =>
      String((await payload.create({ collection, data, overrideAccess: true } as never)).id)
    ids.customer = await created('customers', { name: `E2E 真值核对 ${marker}`, code: `E2E-TC-${marker}`, status: 'active' })
    ids.materialA = await created('materials', { materialCode: codeA, normalizedName: `贴片电阻 ${marker}`, category: '电阻', lifecycleStatus: 'active', isActive: true })
    ids.materialB = await created('materials', { materialCode: `E2E-TC-B-${marker}`, normalizedName: `贴片电容 ${marker}`, category: '电容', lifecycleStatus: 'active', isActive: true })
    ids.stored = await created('stored-files', {
      filename: `e2e-truth-${marker}.xlsx`,
      originalFilename: `e2e-truth-${marker}.xlsx`,
      size: 64,
      sha256: `e2e-truth-${marker}`,
      storageKey: `int/e2e-truth-${marker}.xlsx`,
      bucket: 'autobom',
      sourceType: 'bom',
    })
    ids.bom = await created('bom-files', { file: ids.stored, customer: ids.customer, versionLabel: `e2e-truth-${marker}.xlsx`, hash: `hash-e2e-truth-${marker}`, parseStatus: 'completed', rowCount: 3 })
    // 三行：R1 的首选是电阻（真值表说是电容：类别冲突，这一行有候选）；R2 没有候选（真值表说是电阻）；R3 不在真值里
    const rowKeys = ['rowA', 'rowB', 'rowC'] as const
    for (const [index, spec] of [
      ['R1', '电阻'],
      ['R2', ''],
      ['R3', '电容'],
    ].entries()) {
      const row = await created('bom-rows', {
        bomFile: ids.bom,
        customer: ids.customer,
        rowNo: index + 1,
        refdes: spec[0],
        description: `E2E 真值核对 ${marker} ${spec[0]}`,
        packageRaw: '0603',
        qty: 1,
        currentStatus: 'unprocessed',
        rawData: {},
        normalizedData: { parameterHints: { package: '0603' } },
      })
      rowIds.push(row)
      ids[rowKeys[index]] = row
    }
    ids.truthConflict = await created('truth-records', { customer: ids.customer, refdesPattern: '^R1$', category: '电容', package: '0603' })
    ids.truthNoCandidate = await created('truth-records', { customer: ids.customer, refdesPattern: '^R2$', category: '电阻', package: '0603' })

    // 一次已完成的匹配：R1 的首选是电阻，R3 的首选是电容，R2 没有候选
    const ruleVersion = await ensureDefaultRuleVersion(payload)
    ids.run = await created('matching-runs', { bomFile: ids.bom, customer: ids.customer, ruleVersion: ruleVersion.id, status: 'completed', stats: {} })
    for (const [rowId, materialId] of [
      [ids.rowA, ids.materialA],
      [ids.rowC, ids.materialB],
    ] as const) {
      candidateIds.push(
        await created('matching-candidates', { matchingRun: ids.run, bomRow: rowId, customer: ids.customer, material: materialId, rank: 1, score: 100, matchSource: 'pn' }),
      )
    }

    const context = await browser.newContext()
    page = await context.newPage()
    await login({ page, user: testUser })
    // 前后台都钉成英文：下面按英文文案断言
    await context.addCookies([
      { name: 'autobom-locale', value: 'en', url: base },
      { name: 'payload-lng', value: 'en', url: base },
    ])
  })

  test.afterAll(async () => {
    const client = await getDbPool().connect()
    const others = Object.values(ids).filter((id) => ![ids.bom, ids.run, ids.rowA, ids.rowB, ids.rowC].includes(id))
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [[...Object.values(ids), ...rowIds, ...candidateIds]])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[]) OR bom_row_id = ANY($1::uuid[])', [candidateIds.concat(rowIds)])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [[ids.run]])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rowIds])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [[ids.bom]])
      for (const table of ['stored_files', 'truth_records', 'materials', 'customers']) {
        await client.query(`DELETE FROM "${table}" WHERE id = ANY($1::uuid[])`, [others])
      }
      await client.query('COMMIT')
    } catch {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
    await cleanupTestUser()
  })

  test('the truth tab lists rows whose top pick disagrees with the truth table, filters by kind, and opens the row in the BOM', async () => {
    await page.goto(`${base}/reports?tab=truth&customer=${ids.customer}`)
    await expect(page.getByTestId('reports-page')).toBeVisible()
    // 页签是第五个，当前高亮
    await expect(page.locator('main .tabs a.active')).toHaveText('Truth-table check')
    await expect(page.getByTestId('truth-summary')).toContainText('Rows hit by the truth table (refdes matches): 2; of them checkable: 2.')
    // 指标：核对的 BOM 1 份，对得上 0，类别冲突 1，没有候选 1
    const labels = await page.locator('main .rpt-truth-label').allTextContents()
    expect(labels).toEqual(['BOMs checked: ', 'Agree: ', 'Top pick is not the expected material: ', 'Category conflict: ', 'No candidate: ', 'Cannot be checked: '])

    // 两行对不上：先列类别冲突（R1），再列没有候选（R2）；R3 不在真值里，不列
    const bodyRows = page.locator('main table tbody tr')
    await expect(bodyRows).toHaveCount(2)
    await expect(bodyRows.nth(0)).toContainText('Category conflict')
    await expect(bodyRows.nth(0)).toContainText('R1')
    await expect(bodyRows.nth(0)).toContainText(codeA)
    await expect(bodyRows.nth(1)).toContainText('No candidate')
    await expect(bodyRows.nth(1)).toContainText('R2')
    await expect(bodyRows.nth(1)).not.toContainText(codeA)
    // 每一行都能点回 BOM 的那一行
    await expect(bodyRows.nth(0).locator('a', { hasText: 'Open in BOM' })).toHaveAttribute('href', `/bom/${ids.bom}?row=${ids.rowA}`)
    await expect(bodyRows.nth(1).locator('a', { hasText: 'Open in BOM' })).toHaveAttribute('href', `/bom/${ids.bom}?row=${ids.rowB}`)

    // 点指标上的「类别冲突」：只剩这一种
    await page.locator('main a.badge', { hasText: 'Category conflict' }).click()
    await expect(page).toHaveURL(new RegExp(`/reports\\?tab=truth&customer=${ids.customer}&kind=category_conflict$`))
    await expect(page.locator('main table tbody tr')).toHaveCount(1)
    await expect(page.locator('main select#truth-filter-kind')).toHaveValue('category_conflict')

    // 这个页签的界面文字不含中文（类别、物料编码是数据，不在采集范围里；语言切换器自带各种语言的名字，只采筛选表单的标签）
    const chrome = await page.evaluate(() => {
      const pick = (selector: string) =>
        [...document.querySelectorAll(selector)]
          .filter((element) => element.getBoundingClientRect().width > 0)
          .map((element) => (element.textContent || '').trim())
      return [
        ...pick('main h1'),
        ...pick('main h3'),
        ...pick('main th'),
        ...pick('main .tabs a'),
        ...pick('main .button'),
        ...pick('main p.muted'),
        ...pick('main .filter-bar label'),
        ...pick('main .rpt-truth-label'),
        ...pick('main .filter-bar button'),
      ]
    })
    expect(chrome.length).toBeGreaterThan(10)
    expect(chrome.filter((text) => cjk.test(text))).toEqual([])

    // 点「在 BOM 中查看」：BOM 详情定位到那一行并高亮；R1 有候选，打开的是候选页签
    await page.locator('main table tbody tr').first().locator('a', { hasText: 'Open in BOM' }).click()
    await expect(page).toHaveURL(new RegExp(`/bom/${ids.bom}\\?row=${ids.rowA}$`))
    const focusedA = page.locator(`#bom-row-${ids.rowA}`)
    await expect(focusedA).toBeVisible()
    await expect(focusedA).toHaveClass(/row-focused/)
    await expect(focusedA).toContainText('R1')
    await expect(focusedA).toHaveClass(/cand-group/)
  })

  test('a row without candidates is focused on the raw tab; opening the BOM without ?row= highlights nothing', async () => {
    await page.goto(`${base}/bom/${ids.bom}?row=${ids.rowB}`)
    const focusedB = page.locator(`#bom-row-${ids.rowB}`)
    await expect(focusedB).toBeVisible()
    await expect(focusedB).toHaveClass(/row-focused/)
    await expect(focusedB).not.toHaveClass(/cand-group/)
    await expect(focusedB).toContainText('R2')

    await page.goto(`${base}/bom/${ids.bom}`)
    await expect(page.locator('main h1').first()).toBeVisible()
    await expect(page.locator('.row-focused')).toHaveCount(0)
  })
})
