import { expect, test, type Browser, type BrowserContext } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { expectEnglish } from '../helpers/englishChrome'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 物料复用统计的界面（清单第 196 节，需求 R3）。数据由定时同步按复核结论推导，这里直接把现状与日志写进表里当夹具，
// 只看界面：物料详情页的「复用」块、治理页的「复用率」页签、BOM 详情指标条上的复用率；英文界面下表头是英文。
// 端到端套件由主流程对着运行中的应用跑；本用例自建的数据按记下来的 ID 全部清理
test.describe('物料复用统计', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const email = `e2e-mu-${marker}@autobom.test`
  const track = {
    users: [] as string[],
    roles: [] as string[],
    customers: [] as string[],
    materials: [] as string[],
    bomFiles: [] as string[],
    bomRows: [] as string[],
    storedFiles: [] as string[],
  }
  let payload: Payload
  let customerId = ''
  let materialId = ''
  let materialSingleId = ''
  let materialEmptyId = ''
  let bomFileId = ''
  let restrictedEmail = ''
  let scopedEmail = ''

  const session = async (browser: Browser, locale?: string, withEmail = email): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: withEmail, password: PASSWORD } })
    expect(response.ok(), 'login').toBe(true)
    if (locale) await context.addCookies([{ name: 'autobom-locale', value: locale, url: serverURL }])
    return context
  }

  const sql = async (text: string, values: unknown[] = []) => {
    const client = await getDbPool().connect()
    try {
      return await client.query(text, values)
    } finally {
      client.release()
    }
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000)
    payload = await getPayload({ config })
    const user = await payload.create({
      collection: 'users',
      data: { email, username: `e2e-mu-${marker}`, password: PASSWORD, role: await roleId(payload, 'admin'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    const customer = await payload.create({ collection: 'customers', data: { name: `示例客户甲 ${marker}`, code: `E2E-MU-${marker}` } as never, overrideAccess: true })
    customerId = String(customer.id)
    track.customers.push(customerId)
    // 复用最多的那颗（被两份 BOM 用过——两行现状挂在同一份文件的两行上，份数按文件去重）
    const material = await payload.create({ collection: 'materials', data: { materialCode: `E2E-MU-${marker}-A`, normalizedName: '示例电容 100nF' }, overrideAccess: true })
    materialId = String(material.id)
    track.materials.push(materialId)
    // 只用过一次的那颗
    const materialSingle = await payload.create({ collection: 'materials', data: { materialCode: `E2E-MU-${marker}-B`, normalizedName: '示例电阻 10K' }, overrideAccess: true })
    materialSingleId = String(materialSingle.id)
    track.materials.push(materialSingleId)
    // 没有任何使用现状的第三颗（空状态用）
    const materialEmpty = await payload.create({ collection: 'materials', data: { materialCode: `E2E-MU-${marker}-C`, normalizedName: '示例接插件' }, overrideAccess: true })
    materialEmptyId = String(materialEmpty.id)
    track.materials.push(materialEmptyId)

    // BOM 与两行：现状与日志直接写表（同步服务的推导逻辑在集成用例里对着真实链路验证过，这里只给界面造数据）
    const stored = await sql(
      `INSERT INTO stored_files (id, storage_key, filename, original_filename, mime_type, size, sha256, bucket, source_type, updated_at, created_at)
       VALUES (gen_random_uuid(), $1, 'placeholder.xlsx', 'placeholder.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 16, $2, 'autobom', 'bom', now(), now())
       RETURNING id`,
      [`e2e-material-usage/${marker}/placeholder.xlsx`, `sha-${marker}`],
    )
    const storedFileId = String(stored.rows[0]!.id)
    track.storedFiles.push(storedFileId)
    const bom = await sql(
      `INSERT INTO bom_files (id, file_id, customer_id, version_label, hash, parse_status, row_count, project_name, updated_at, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'completed', 2, '示例项目一', now(), now() - interval '10 days')
       RETURNING id`,
      [storedFileId, customerId, `E2E-MU-${marker}-V1`, `hash-${marker}`],
    )
    bomFileId = String(bom.rows[0]!.id)
    track.bomFiles.push(bomFileId)
    const rows = await sql(
      `INSERT INTO bom_rows (id, bom_file_id, customer_id, row_no, raw_data, refdes, qty, current_status, updated_at, created_at)
       VALUES (gen_random_uuid(), $1, $2, 1, '{"refdes":"C1"}', 'C1', 1, 'confirmed', now(), now() - interval '10 days'),
              (gen_random_uuid(), $1, $2, 2, '{"refdes":"R1"}', 'R1', 1, 'confirmed', now(), now() - interval '10 days')
       RETURNING id, row_no`,
      [bomFileId, customerId],
    )
    const rowIds = rows.rows as Array<{ id: string; row_no: string }>
    // 现状：两个行都确认了料（第一行用复用最多的料，第二行只用过一次的料）
    for (const [index, rowId] of rowIds.entries()) {
      const materialForRow = index === 0 ? materialId : materialSingleId
      await sql(
        `INSERT INTO material_usages (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
         VALUES ($1, $2, $3, $4, '示例项目一', 1, 1, now() - interval '9 days', now() - interval '1 day', 'sync')`,
        [materialForRow, bomFileId, String(rowId.id), customerId],
      )
    }
    // 日志：复用最多的那颗多一条「别的项目先用过」的历史（演示 mock 风格的虚构项目名），复用率才有非零的分子
    await sql(
      `INSERT INTO material_usage_events (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, kind, source, occurred_at, sync_batch)
       VALUES ($1, $2, NULL, $3, '示例-智能温控器', 1, 1, 'add', 'mock', now() - interval '30 days', 'e2e-mock'),
              ($1, $2, NULL, $3, '示例-蓝牙音箱', 1, 1, 'add', 'mock', now() - interval '20 days', 'e2e-mock')`,
      [materialId, bomFileId, customerId],
    )

    // 另一个客户（乙）在另一份 BOM 里也用了第一颗料：管理员看到复用次数 2，客户范围受限的账号只数到 1（清单第 196 节的范围用例）
    const otherCustomer = await payload.create({ collection: 'customers', data: { name: `示例客户乙 ${marker}`, code: `E2E-MU-OTHER-${marker}` } as never, overrideAccess: true })
    const otherCustomerId = String(otherCustomer.id)
    track.customers.push(otherCustomerId)
    const otherStored = await sql(
      `INSERT INTO stored_files (id, storage_key, filename, original_filename, mime_type, size, sha256, bucket, source_type, updated_at, created_at)
       VALUES (gen_random_uuid(), $1, 'other.xlsx', 'other.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 16, $2, 'autobom', 'bom', now(), now())
       RETURNING id`,
      [`e2e-material-usage/${marker}/other.xlsx`, `sha-other-${marker}`],
    )
    const otherStoredId = String(otherStored.rows[0]!.id)
    track.storedFiles.push(otherStoredId)
    const otherBom = await sql(
      `INSERT INTO bom_files (id, file_id, customer_id, version_label, hash, parse_status, row_count, project_name, updated_at, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'completed', 1, '示例项目二', now(), now() - interval '5 days')
       RETURNING id`,
      [otherStoredId, otherCustomerId, `E2E-MU-${marker}-O1`, `hash-other-${marker}`],
    )
    const otherBomId = String(otherBom.rows[0]!.id)
    track.bomFiles.push(otherBomId)
    const otherRow = await sql(
      `INSERT INTO bom_rows (id, bom_file_id, customer_id, row_no, raw_data, refdes, qty, current_status, updated_at, created_at)
       VALUES (gen_random_uuid(), $1, $2, 1, '{"refdes":"C9"}', 'C9', 1, 'confirmed', now(), now() - interval '5 days')
       RETURNING id`,
      [otherBomId, otherCustomerId],
    )
    const otherRowId = String(otherRow.rows[0]!.id)
    track.bomRows.push(otherRowId)
    await sql(
      `INSERT INTO material_usages (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
       VALUES ($1, $2, $3, $4, '示例项目二', 1, 1, now() - interval '4 days', now() - interval '2 days', 'sync')`,
      [materialId, otherBomId, otherRowId, otherCustomerId],
    )

    // 两个范围账号：restricted 没有「物料：查看」（列表页给出拒绝面板）；scoped 有读取权限、数据范围只含客户甲
    const restrictedRole = await payload.create({
      collection: 'roles',
      data: { name: `E2E 复用无权限 ${marker}`, code: `e2e-mu-${marker}-ro`, permissions: ['bom.read'], dataScope: 'all', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(restrictedRole.id))
    const scopedRole = await payload.create({
      collection: 'roles',
      data: { name: `E2E 复用受限 ${marker}`, code: `e2e-mu-${marker}-sc`, permissions: ['materials.read'], dataScope: 'customers', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(scopedRole.id))
    const accounts: Array<{ slug: string; role: typeof restrictedRole; accessibleCustomers: string[] }> = [
      { slug: 'noaccess', role: restrictedRole, accessibleCustomers: [] },
      { slug: 'scoped', role: scopedRole, accessibleCustomers: [customerId] },
    ]
    for (const { slug, role, accessibleCustomers } of accounts) {
      const account = await payload.create({
        collection: 'users',
        data: {
          email: `e2e-mu-${slug}-${marker}@autobom.test`,
          username: `e2e-mu-${slug}-${marker}`,
          password: PASSWORD,
          role: role.id,
          status: 'active',
          _verified: true,
          accessibleCustomers,
        },
        overrideAccess: true,
      })
      track.users.push(String(account.id))
      if (slug === 'noaccess') restrictedEmail = `e2e-mu-noaccess-${marker}@autobom.test`
      else scopedEmail = `e2e-mu-scoped-${marker}@autobom.test`
    }
  })

  test.afterAll(async () => {
    // 只清理本用例创建的数据，放进一个事务（收尾事务之间先拿同一把咨询锁排队，见 helpers/teardownLock.ts）
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      // 逆序清理：使用数据 → 行 → BOM → 物料 → 文件库 → 客户 → 账号
      await client.query(`DELETE FROM material_usage_events WHERE material_id = ANY($1::uuid[])`, [track.materials])
      await client.query(`DELETE FROM material_usages WHERE material_id = ANY($1::uuid[])`, [track.materials])
      await client.query(`DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])`, [track.bomFiles])
      for (const id of track.bomFiles) await client.query(`DELETE FROM bom_files WHERE id = $1`, [id])
      for (const id of track.materials) await client.query(`DELETE FROM materials WHERE id = $1`, [id])
      for (const id of track.storedFiles) await client.query(`DELETE FROM stored_files WHERE id = $1`, [id])
      for (const id of track.customers) await client.query(`DELETE FROM customers WHERE id = $1`, [id])
      for (const id of track.users) await client.query(`DELETE FROM users WHERE id = $1`, [id])
      for (const id of track.roles) await client.query(`DELETE FROM roles WHERE id = $1`, [id])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })

  test('物料详情页的「复用」块：份数、项目数、第一次 / 最后一次使用与项目列表（带 BOM 链接）', async ({ browser }) => {
    const context = await session(browser)
    const page = await context.newPage()
    await page.goto(`${serverURL}/materials/${materialId}`)
    const reuse = page.getByTestId('matd-reuse')
    await expect(reuse, '复用块').toBeVisible()
    await expect(reuse).toContainText('复用次数')
    await expect(reuse).toContainText('项目数')
    await expect(reuse).toContainText('示例客户甲')
    await expect(reuse).toContainText('示例项目一')
    // 项目列表里给通到 BOM 详情的链接
    await expect(reuse.locator(`a[href="/bom/${bomFileId}"]`)).toBeVisible()
    // 手机宽度下首次 / 最近使用各占两行（日期一行、时间一行），都在卡片里：不断在数字中间，也不伸出卡片
    await page.setViewportSize({ width: 390, height: 900 })
    await page.goto(`${serverURL}/materials/${materialId}`)
    const fits = await reuse.locator('.metric-value-datetime').evaluateAll((nodes) =>
      nodes.map((node) => {
        const card = node.closest('.card')
        if (!card) return false
        const box = node.getBoundingClientRect()
        const limit = card.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(card).paddingRight)
        const spans = [...node.querySelectorAll('span')]
        return spans.length === 2 && box.right <= limit + 0.5 && spans.every((span) => span.getBoundingClientRect().width <= box.width + 0.5)
      }),
    )
    expect(fits.length).toBe(2)
    expect(fits.every(Boolean)).toBe(true)
    await context.close()
  })

  test('没有使用数据的物料：复用块给出可读的空状态', async ({ browser }) => {
    const context = await session(browser)
    const page = await context.newPage()
    // 第三颗料没有任何使用现状：块还在，显示空状态而不是表格
    await page.goto(`${serverURL}/materials/${materialEmptyId}`)
    const reuse = page.getByTestId('matd-reuse')
    await expect(reuse).toBeVisible()
    await expect(reuse).toContainText('还没有 BOM 用过这只料')
    await context.close()
  })

  test('物料检索列表多「复用次数」一列，按它排序时最多的排最前', async ({ browser }) => {
    const context = await session(browser)
    const page = await context.newPage()
    // 三只料的编码都是「E2E-MU-<标记>-A / B / C」，按前缀搜正好三只；按编码排时 A 在第一行
    await page.goto(`${serverURL}/materials?q=${encodeURIComponent(`E2E-MU-${marker}`)}`)
    await expect(page.locator('th', { hasText: '复用次数' })).toBeVisible()
    await expect(page.locator('tbody tr')).toHaveCount(3)
    // 带关键字 + 按复用次数排序：A 被两份 BOM 用过，排到第一行，复用次数是 2
    await page.goto(`${serverURL}/materials?q=${encodeURIComponent(`E2E-MU-${marker}`)}&sort=reuse`)
    const rows = page.locator('tbody tr')
    await expect(rows).toHaveCount(3)
    await expect(rows.first()).toContainText(`E2E-MU-${marker}-A`)
    await expect(rows.nth(1)).toContainText(`E2E-MU-${marker}-B`)
    await expect(rows.nth(2)).toContainText(`E2E-MU-${marker}-C`)
    await context.close()
  })

  test('治理页「复用率」页签：复用最多的物料、只用过一次的只数、按客户的复用率', async ({ browser }) => {
    const context = await session(browser)
    const page = await context.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=reuse`)
    await expect(page.locator('.tab.active', { hasText: '复用率' })).toBeVisible()
    await expect(page.getByTestId('gov-reuse-single')).toBeVisible()
    await expect(page.locator('th', { hasText: '复用次数' }).first()).toBeVisible()
    await expect(page.locator('th', { hasText: '已确认行数' })).toBeVisible()
    await expect(page.locator('td', { hasText: `E2E-MU-${marker}-A` })).toBeVisible()
    await expect(page.locator('td', { hasText: '示例客户甲' }).first()).toBeVisible()
    await context.close()
  })

  test('没有「物料：查看」的账号：物料列表带不带 sort=reuse 都是同一个拒绝面板（清单第 196 节）', async ({ browser }) => {
    const context = await session(browser, undefined, restrictedEmail)
    const page = await context.newPage()
    await page.goto(`${serverURL}/materials?sort=reuse`)
    await expect(page.locator('h2', { hasText: '无权查看物料库' })).toBeVisible()
    await page.goto(`${serverURL}/materials`)
    await expect(page.locator('h2', { hasText: '无权查看物料库' })).toBeVisible()
    // 拒绝面板里没有列表（「复用次数」表头不出现）
    await expect(page.locator('th', { hasText: '复用次数' })).toHaveCount(0)
    await context.close()
  })

  test('客户范围受限的账号：复用次数只数自己客户名下的 BOM（清单第 196 节）', async ({ browser }) => {
    // 管理员（全局范围）：第一颗料被两份 BOM（客户甲与客户乙各一份）用过，复用次数 2
    const adminContext = await session(browser)
    const adminPage = await adminContext.newPage()
    await adminPage.goto(`${serverURL}/materials?q=${encodeURIComponent(`E2E-MU-${marker}`)}&sort=reuse`)
    // 第 9 列（从 0 数第 8 列）才是「复用次数」：资料这一轮在物料列表最前面加了收藏星标一列
    await expect(adminPage.locator('tbody tr', { hasText: `E2E-MU-${marker}-A` }).locator('td').nth(8)).toHaveText('2')
    await adminContext.close()

    // 客户范围只含甲的账号：乙名下的那一次不计，复用次数 1
    const scopedContext = await session(browser, undefined, scopedEmail)
    const scopedPage = await scopedContext.newPage()
    await scopedPage.goto(`${serverURL}/materials?q=${encodeURIComponent(`E2E-MU-${marker}`)}&sort=reuse`)
    await expect(scopedPage.locator('tbody tr', { hasText: `E2E-MU-${marker}-A` }).locator('td').nth(8)).toHaveText('1')
    await scopedContext.close()
  })

  test('BOM 详情的指标条多「复用率」一项（有已确认物料的行才显示）', async ({ browser }) => {
    const context = await session(browser)
    const page = await context.newPage()
    await page.goto(`${serverURL}/bom/${bomFileId}`)
    const rate = page.getByTestId('bom-reuse-rate')
    await expect(rate, '复用率指标').toBeVisible()
    await expect(rate).toContainText('%')
    await context.close()
  })

  test('英文界面：复用块与治理页签的表头都是英文（表头不含汉字）', async ({ browser }) => {
    const context = await session(browser, 'en')
    const page = await context.newPage()
    await page.goto(`${serverURL}/materials/${materialId}`)
    const reuse = page.getByTestId('matd-reuse')
    await expect(reuse).toBeVisible()
    // 表头有五个：只数这一块里的表头、要数到五个，逐个看（对一组元素断言会报严格模式），没有汉字、也没有没填的 {占位符}
    await expectEnglish(page, 'MU_DETAIL_REUSE_HEADERS', { text: '[data-testid="matd-reuse"] th', attributes: [] }, 4)
    await page.goto(`${serverURL}/materials/governance?tab=reuse`)
    await expect(page.locator('.tab.active', { hasText: 'Reuse rate' })).toBeVisible()
    // 只数「复用率」页签里两张表的表头（复用最多的物料四个、按客户的复用率四个），要数到八个——范围限定在这两张表里，页面别处的表头不替它数
    await expectEnglish(page, 'MU_GOVERNANCE_REUSE_HEADERS', { text: '[data-resizable-table="governance.reuse"] th, [data-resizable-table="governance.reuse.customers"] th', attributes: [] }, 7)
    await context.close()
  })
})
