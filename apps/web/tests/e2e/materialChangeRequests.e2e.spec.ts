import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { getPayload, type Payload } from 'payload'

import { getDbPool } from '../../src/lib/db/pool'
import config from '../../src/payload.config.js'
import { clientHeaders } from '../helpers/clientHeaders'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'
const CJK = /[\u3400-\u9fff]/

// 物料变更申请（物料变更申请新建入口这一轮，清单第 121 节）。页面上走通四类申请与审批，接口上的权限另算：
//   - 治理页「新建申请」对话框：修改申请选了物料按当前值预填、只提交改动的字段；审批的人看得到目标与拟变更
//   - 驳回在对话框里写原因；通过之后物料真的改了；申请人收到通知，通知里的链接定位到那一条申请
//   - 物料详情页「申请停用」、重复物料页签「申请合并」带着参数进对话框；直接合并先弹确认框
//   - 状态筛选与翻页、申请人不自审（页面与接口）、没有「物料：查看」的账号打不开、英文界面、手机宽度、徽标与按钮的样式
// 用例自建的账号、角色、物料、类目、制造商、申请与通知全部按记下来的 ID 清理
test.describe('物料变更申请', () => {
  test.describe.configure({ mode: 'serial' })
  const marker = Date.now().toString(36)
  const emailOf = (name: string) => `e2e-mcr-${marker}-${name}@autobom.test`
  const code = (suffix: string) => `E2E-MCR-${marker}-${suffix}`
  const track = { role: '', users: [] as string[], categories: [] as string[], manufacturers: [] as string[], materials: [] as string[], requests: [] as string[] }
  // 各条记录的 ID：requester / engineer / auditor / noRead 是账号，update / create / deprecate / merge / self 是申请，materialA … materialF 是物料
  const ids: Record<string, string> = {}
  let payload: Payload

  const session = async (browser: Browser, email: string, locale?: string): Promise<BrowserContext> => {
    const context = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    const response = await context.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
    expect(response.ok(), `login as ${email}`).toBe(true)
    if (locale) await context.addCookies([{ name: 'autobom-locale', value: locale, url: serverURL }])
    return context
  }
  const rowOf = (page: Page, id: string) => page.locator(`tr[data-request-id="${id}"]`)

  // 在对话框里选物料：输入编码 → 从检索结果里点那一条 → 选中的物料显示出来
  const pickMaterial = async (page: Page, testId: string, materialCode: string) => {
    await page.getByTestId(`${testId}-search`).fill(materialCode)
    const options = page.getByTestId(`${testId}-options`)
    await expect(options, `${testId} options`).toBeVisible()
    await options.locator('button', { hasText: materialCode }).first().click()
    await expect(page.getByTestId(`${testId}-picked`), `${testId} picked`).toContainText(materialCode)
  }

  // 提交对话框：等接口回 201，地址里带着刚提交那一条的 ID
  const submitDialog = async (page: Page) => {
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith('/api/materials/change-requests') && res.request().method() === 'POST'),
      page.getByTestId('cr-submit').click(),
    ])
    expect(response.status(), 'SUBMIT_STATUS').toBe(201)
    await page.waitForURL(/tab=requests&focus=/)
    const id = new URL(page.url()).searchParams.get('focus') || ''
    expect(id, 'FOCUS_ID').not.toBe('')
    track.requests.push(id)
    return id
  }

  // 审批的人点「通过」或「驳回」：等接口回 200，这一行的状态徽标变成目标状态
  const decide = async (page: Page, id: string, action: 'approve' | 'reject', note = '') => {
    const row = rowOf(page, id)
    if (action === 'reject') {
      await row.getByTestId('cr-reject').click()
      const dialog = page.getByTestId('cr-reject-dialog')
      await expect(dialog, 'REJECT_DIALOG').toBeVisible()
      await expect(page.getByTestId('cr-reject-submit'), 'REJECT_SUBMIT_DISABLED_WITHOUT_NOTE').toBeDisabled()
      await page.getByTestId('cr-reject-note').fill(note)
    }
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().includes(`/api/materials/change-requests/${id}/decide`) && res.request().method() === 'POST'),
      action === 'reject' ? page.getByTestId('cr-reject-submit').click() : row.getByTestId('cr-approve').click(),
    ])
    expect(response.status(), `DECIDE_${action.toUpperCase()}_STATUS`).toBe(200)
    const label = action === 'reject' ? '已驳回' : '已通过'
    await expect(row.locator('.badge', { hasText: label }), `STATUS_${action.toUpperCase()}`).toBeVisible()
    if (action === 'reject') await expect(page.getByTestId('cr-reject-dialog'), 'REJECT_DIALOG_CLOSED').toBeHidden()
  }

  // 物料详情页上某一个字段的值（左边是叫法、右边是值）
  const fieldValue = (page: Page, label: string) => page.locator('.panel.job-detail > div').filter({ hasText: label }).locator('strong')
  // 页头指标格里的值（物料编码、生命周期在指标格里，不在下面的字段清单里）
  const metricOf = (page: Page, label: string) => page.locator('.metric-grid > .card').filter({ hasText: label }).locator('.metric-value')

  const makeMaterial = async (suffix: string, extra: Record<string, unknown> = {}) => {
    const doc = await payload.create({
      collection: 'materials',
      data: {
        materialCode: code(suffix),
        normalizedName: `E2E 变更申请 ${marker} ${suffix}`,
        category: '电阻',
        manufacturer: 'YAGEO',
        manufacturerPN: code(`PN-${suffix}`),
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
        ...extra,
      },
      overrideAccess: true,
    })
    track.materials.push(String(doc.id))
    return String(doc.id)
  }

  test.beforeAll(async () => {
    // 造四个账号、角色、类目、制造商与六条物料
    test.setTimeout(120_000)
    payload = await getPayload({ config })
    const addUser = async (name: string, role: string) => {
      const email = emailOf(name)
      const user = await payload.create({
        collection: 'users',
        data: { email, username: `e2e-mcr-${marker}-${name}`, password: PASSWORD, role, status: 'active', _verified: true },
        overrideAccess: true,
      })
      track.users.push(String(user.id))
      return String(user.id)
    }
    // 提交的人只有「物料：查看」（内置的普通用户）；审批的人是物料工程师；只读审计员看得到列表但没有审批按钮
    ids.requester = await addUser('requester', await roleId(payload, 'user'))
    ids.engineer = await addUser('engineer', await roleId(payload, 'engineer'))
    ids.auditor = await addUser('auditor', await roleId(payload, 'auditor'))
    const role = await payload.create({
      collection: 'roles',
      data: {
        name: `E2E 看不到物料 ${marker}`,
        code: `e2e-mcr-no-read-${marker}`,
        permissions: ['bom.read'],
        dataScope: 'all',
        isSystem: false,
        status: 'active',
      },
      overrideAccess: true,
    })
    track.role = String(role.id)
    ids.noRead = await addUser('noread', track.role)

    const category = await payload.create({
      collection: 'material-categories',
      data: { code: code('CAT'), name: `E2E 类目 ${marker}`, parameterTemplate: [] },
      overrideAccess: true,
    })
    track.categories.push(String(category.id))
    const manufacturer = await payload.create({
      collection: 'manufacturers',
      data: { code: code('MFR'), name: `E2E-MFR-${marker}`, aliases: [], tier: 'standard' },
      overrideAccess: true,
    })
    track.manufacturers.push(String(manufacturer.id))

    ids.materialA = await makeMaterial('A')
    ids.materialB = await makeMaterial('B')
    // 两对重复物料：同一制造商 PN（只是大小写与空格不同），检测时归到一簇。先建的是主物料
    ids.materialC = await makeMaterial('C', { manufacturerPN: code('PNDUP') })
    ids.materialD = await makeMaterial('D', { manufacturerPN: ` ${code('PNDUP').toLowerCase()} ` })
    ids.materialE = await makeMaterial('E', { manufacturerPN: code('PAIR') })
    ids.materialF = await makeMaterial('F', { manufacturerPN: ` ${code('PAIR').toLowerCase()} ` })
  })

  test.afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删，放进一个事务。待审批的通知发给库里所有持「物料：维护」的启用账号
    // （包括种子账号），按「本用例的申请名下」删
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      const idsOf = async (sql: string, values: unknown[]) => (await client.query<{ id: string }>(sql, values)).rows.map((row) => row.id)
      const notices = await idsOf('SELECT id FROM notifications WHERE target_id = ANY($1::text[])', [track.requests])
      if (notices.length > 0) await client.query('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [notices])
      const requests = [
        ...new Set([...track.requests, ...(await idsOf('SELECT id FROM material_change_requests WHERE requested_by_id = ANY($1::uuid[])', [track.users]))]),
      ]
      await client.query('DELETE FROM material_change_requests WHERE id = ANY($1::uuid[])', [requests])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        track.users,
        [...requests, ...track.materials, ...track.categories, ...track.manufacturers],
      ])
      await client.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [track.materials])
      await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [track.materials])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [track.materials])
      await client.query('DELETE FROM material_categories WHERE id = ANY($1::uuid[])', [track.categories])
      await client.query('DELETE FROM manufacturers WHERE id = ANY($1::uuid[])', [track.manufacturers])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
      await client.query('DELETE FROM roles WHERE id = $1::uuid', [track.role])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })

  test('修改申请：治理页新建、审批的人看得到目标与拟变更、通过之后物料真的改了、申请人收到通知', async ({ browser }, testInfo) => {
    const mine = await session(browser, emailOf('requester'))
    const page = await mine.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=requests`)
    await expect(page.getByTestId('cr-panel'), 'CR_PANEL').toBeVisible()

    // 「新建申请」→ 类型选「修改」→ 检索并选中目标物料 → 表单按它当前的值预填
    await page.getByTestId('cr-new').click()
    const dialog = page.getByTestId('cr-dialog')
    await expect(dialog, 'DIALOG').toBeVisible()
    await expect(dialog.locator('h3'), 'DIALOG_TITLE').toHaveText('新建物料变更申请')
    await page.getByTestId('cr-type').selectOption('update')
    await pickMaterial(page, 'cr-target', code('A'))
    await expect(page.getByTestId('cr-defaultPackage'), 'PREFILLED_PACKAGE').toHaveValue('0603')
    await expect(page.getByTestId('cr-materialCode'), 'PREFILLED_CODE').toHaveValue(code('A'))

    // 不写原因就提交：前端拦住，不发请求
    await page.getByTestId('cr-defaultPackage').fill('0805')
    await page.getByTestId('cr-categoryNode').selectOption(track.categories[0])
    await page.getByTestId('cr-submit').click()
    await expect(page.getByTestId('cr-error'), 'REASON_REQUIRED').toHaveText('请填写申请原因。')
    await expect(page).toHaveURL(/tab=requests$/)
    await page.screenshot({ path: testInfo.outputPath('cr-dialog-update-zh.png') })

    await page.getByTestId('cr-reason').fill('封装写错了，规格书是 0805')
    ids.update = await submitDialog(page)

    // 定位到刚提交的那一条：固定在最前面并高亮。一行里看得到类型、状态、目标、拟变更、原因、申请人；
    // 提交的人没有「物料：维护」，看不到通过 / 驳回
    const focused = page.getByTestId('cr-focus-row')
    await expect(focused, 'FOCUSED_ROW').toBeVisible()
    await expect(focused).toHaveAttribute('data-request-id', ids.update)
    // 这一行有淡底色和左侧的品牌色竖条；「拟变更」「原因」两格允许换行——表格的单元格默认不换行、超出省略，
    // 这两条规则都认表格上的 cr-table 类名（曾经只加了 data-testid，长内容被整个裁掉）
    await expect(focused.locator('td').first(), 'FOCUSED_ROW_HIGHLIGHTED').toHaveCSS('box-shadow', /inset/)
    await expect(focused.locator('td.cr-wrap').first(), 'CHANGE_CELL_WRAPS').toHaveCSS('white-space', 'normal')
    await expect(page.locator(`tr[data-request-id="${ids.update}"]`), 'PINNED_NOT_DUPLICATED').toHaveCount(1)
    await expect(focused, 'ROW_TEXT').toContainText('修改物料')
    await expect(focused, 'ROW_TEXT').toContainText('待审批')
    await expect(focused, 'ROW_TEXT').toContainText(code('A'))
    // 这条申请改了两个字段，「拟变更」有两行，逐行核对
    const packageChange = focused.locator('.cr-change', { hasText: '默认封装' })
    await expect(packageChange, 'CHANGES').toContainText('0603')
    await expect(packageChange, 'CHANGES').toContainText('0805')
    // 所属类目原来是空的：空值显示成「—」，不是「（清空）」（那是拟改为一侧要清空时的写法）
    await expect(focused.locator('.cr-change', { hasText: '所属类目' }), 'CATEGORY_CHANGE').toHaveText(`所属类目 — → E2E 类目 ${marker}`)
    await expect(focused, 'ROW_TEXT').toContainText('封装写错了，规格书是 0805')
    await expect(focused, 'ROW_TEXT').toContainText(`e2e-mcr-${marker}-requester`)
    await expect(focused.getByTestId('cr-approve'), 'NO_APPROVE_FOR_REQUESTER').toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('cr-list-zh.png') })
    // 提交的人不是审批的人，铃铛上没有新通知
    await page.goto(`${serverURL}/dashboard`)
    await expect(page.locator('.notif-badge'), 'REQUESTER_NOT_NOTIFIED').toHaveCount(0)

    // 审批的人：铃铛有未读；这一行上有通过 / 驳回；通过之后状态变了、物料真的改了
    const theirs = await session(browser, emailOf('engineer'))
    const approver = await theirs.newPage()
    await approver.goto(`${serverURL}/materials/governance?tab=requests`)
    await expect(approver.locator('.notif-badge'), 'APPROVER_NOTIFIED').toBeVisible()
    await expect(rowOf(approver, ids.update).getByTestId('cr-approve'), 'APPROVE_BUTTON').toBeVisible()
    await expect(rowOf(approver, ids.update).getByTestId('cr-reject'), 'REJECT_BUTTON').toBeVisible()
    await decide(approver, ids.update, 'approve')
    // 通过之后这一行显示「改之前 → 改之后」：旧值是审批那一刻记在申请上的，不看物料此刻的值（它已经是改动之后的样子）。
    // 所属类目原来是空的：改之前显示成「—」
    await expect(rowOf(approver, ids.update).locator('.cr-change', { hasText: '默认封装' }), 'APPROVED_ROW_BEFORE_AND_AFTER').toHaveText(
      '默认封装 0603 → 0805',
    )
    await expect(rowOf(approver, ids.update).locator('.cr-change', { hasText: '所属类目' }), 'APPROVED_ROW_EMPTY_BEFORE').toHaveText(
      `所属类目 — → E2E 类目 ${marker}`,
    )
    await expect(rowOf(approver, ids.update), 'DECIDER_RECORDED').toContainText(`e2e-mcr-${marker}-engineer`)
    await expect(rowOf(approver, ids.update).getByTestId('cr-approve'), 'APPROVE_GONE').toHaveCount(0)

    await approver.goto(`${serverURL}/materials/${ids.materialA}`)
    await expect(fieldValue(approver, '默认封装'), 'MATERIAL_UPDATED').toHaveText('0805')
    await expect(fieldValue(approver, '分类'), 'MATERIAL_CATEGORY_KEPT').toHaveText('电阻')
    // 所属类目这个关联也写进去了（详情页不显示它，直接查记录）
    const updated = (await payload.findByID({ collection: 'materials', id: ids.materialA, depth: 0, overrideAccess: true })) as { categoryNode: string | { id: string } }
    expect(String(updated.categoryNode), 'MATERIAL_CATEGORY_NODE').toBe(track.categories[0])
    await theirs.close()

    // 提交的人收到「已通过」；通知里的链接定位到那一条申请
    await page.goto(`${serverURL}/notifications`)
    const link = page.getByRole('link', { name: '物料变更申请已通过' })
    await expect(link, 'APPROVED_NOTICE').toHaveAttribute('href', `/materials/governance?tab=requests&focus=${ids.update}`)
    await link.click()
    await page.waitForURL(/tab=requests&focus=/)
    await expect(page.getByTestId('cr-focus-row'), 'NOTICE_LINK_FOCUS').toContainText('已通过')
    await mine.close()
  })

  test('新建申请与驳回：驳回要在对话框里写原因，申请人收到带原因的通知，没有建出物料', async ({ browser }) => {
    const mine = await session(browser, emailOf('requester'))
    const page = await mine.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=requests`)
    await page.getByTestId('cr-new').click()
    await expect(page.getByTestId('cr-type'), 'DEFAULT_TYPE').toHaveValue('create')
    // 不填编码与名称就提交：前端拦住
    await page.getByTestId('cr-reason').fill('新项目要用')
    await page.getByTestId('cr-submit').click()
    await expect(page.getByTestId('cr-error'), 'CODE_NAME_REQUIRED').toHaveText('新建物料要填物料编码与标准名称。')
    await page.getByTestId('cr-materialCode').fill(code('NEW'))
    await page.getByTestId('cr-normalizedName').fill(`E2E 新物料 ${marker}`)
    await page.getByTestId('cr-manufacturerPN').fill(code('PN-NEW'))
    ids.create = await submitDialog(page)

    const row = rowOf(page, ids.create)
    await expect(row, 'ROW_TEXT').toContainText('新建物料')
    await expect(row.locator('.badge', { hasText: '新建' }), 'NEW_BADGE').toBeVisible()
    await expect(row, 'ROW_TEXT').toContainText(code('NEW'))
    await expect(row, 'ROW_TEXT').toContainText(`E2E 新物料 ${marker}`)
    await expect(row.locator('.cr-change', { hasText: '制造商 PN' }), 'CHANGES').toContainText(code('PN-NEW'))

    // 审批的人驳回：对话框里写原因；空着不能提交
    const theirs = await session(browser, emailOf('engineer'))
    const approver = await theirs.newPage()
    await approver.goto(`${serverURL}/materials/governance?tab=requests`)
    await decide(approver, ids.create, 'reject', '编码不规范，请用「公司前缀-序号」')
    await expect(rowOf(approver, ids.create), 'NOTE_SHOWN').toContainText('编码不规范，请用「公司前缀-序号」')
    await theirs.close()

    // 申请人收到「被驳回」，通知页上看得到原因；没有建出物料
    await page.goto(`${serverURL}/notifications`)
    const link = page.getByRole('link', { name: '物料变更申请被驳回' })
    await expect(link, 'REJECTED_NOTICE').toHaveAttribute('href', `/materials/governance?tab=requests&focus=${ids.create}`)
    await expect(page.locator('.notif-table'), 'REJECTED_NOTICE_NOTE').toContainText('编码不规范，请用「公司前缀-序号」')
    const built = await payload.count({ collection: 'materials', where: { materialCode: { equals: code('NEW') } }, overrideAccess: true })
    expect(built.totalDocs, 'NO_MATERIAL_CREATED').toBe(0)
    await mine.close()
  })

  test('从物料详情页「申请停用」进来：带着这条物料打开对话框；通过之后物料停用', async ({ browser }, testInfo) => {
    const mine = await session(browser, emailOf('requester'))
    const page = await mine.newPage()
    await page.goto(`${serverURL}/materials/${ids.materialB}`)
    await expect(page.getByTestId('matd-request-update'), 'ENTRY_UPDATE').toBeVisible()
    await page.getByTestId('matd-request-deprecate').click()
    await page.waitForURL(/tab=requests&new=deprecate&target=/)
    await expect(page.getByTestId('cr-dialog'), 'DIALOG_OPENED_BY_LINK').toBeVisible()
    await expect(page.getByTestId('cr-type'), 'TYPE_FROM_LINK').toHaveValue('deprecate')
    await expect(page.getByTestId('cr-target-picked'), 'TARGET_FROM_LINK').toContainText(code('B'))
    await expect(page.getByTestId('cr-dialog'), 'DEPRECATE_HINT').toContainText('通过之后：这个物料置为停用')
    await page.screenshot({ path: testInfo.outputPath('cr-dialog-deprecate-zh.png') })
    await page.getByTestId('cr-reason').fill('这个料停产了，买不到')
    ids.deprecate = await submitDialog(page)
    // 关掉之后地址里不再带预填参数
    expect(new URL(page.url()).searchParams.get('new'), 'LINK_PARAMS_CLEARED').toBeNull()
    await mine.close()

    const theirs = await session(browser, emailOf('engineer'))
    const approver = await theirs.newPage()
    await approver.goto(`${serverURL}/materials/governance?tab=requests`)
    // 停用申请的拟变更是固定的两项
    const deprecateRow = rowOf(approver, ids.deprecate)
    await expect(deprecateRow.locator('.cr-change', { hasText: '有效物料' }), 'DEPRECATE_ACTIVE_ROW').toContainText('否')
    await expect(deprecateRow.locator('.cr-change', { hasText: '生命周期' }), 'DEPRECATE_LIFECYCLE_ROW').toContainText('停产')
    await decide(approver, ids.deprecate, 'approve')
    // 通过之后这两行显示「改之前 → 改之后」：旧值是审批那一刻记在申请上的
    await expect(deprecateRow.locator('.cr-change', { hasText: '有效物料' }), 'APPROVED_DEPRECATE_ACTIVE_ROW').toHaveText('有效物料 是 → 否')
    await expect(deprecateRow.locator('.cr-change', { hasText: '生命周期' }), 'APPROVED_DEPRECATE_LIFECYCLE_ROW').toHaveText('生命周期 量产 → 停产')
    await approver.goto(`${serverURL}/materials/${ids.materialB}`)
    await expect(fieldValue(approver, '有效物料'), 'MATERIAL_INACTIVE').toHaveText('否')
    await expect(metricOf(approver, '生命周期'), 'MATERIAL_EOL').toHaveText('停产')
    await theirs.close()
  })

  test('重复物料页签「申请合并」：先按制造商 PN 找到那一簇，带着主物料与重复物料进对话框；通过之后重复物料停用', async ({ browser }) => {
    const mine = await session(browser, emailOf('requester'))
    const page = await mine.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=duplicates`)
    // 库里重复簇很多，按制造商 PN 的一部分检索才找得到这一簇
    await page.getByTestId('gov-dup-q').fill(code('PNDUP'))
    await page.getByTestId('gov-dup-q').press('Enter')
    await page.waitForURL(/tab=duplicates&q=/)
    // 汇总卡片上的数字是匹配的簇的总数（跟着检索词走），不是列表的条数
    await expect(page.locator('.kpi-grid .kpi-card').filter({ hasText: '疑似重复簇' }).locator('.kpi-value'), 'DUPLICATE_TOTAL_FOLLOWS_SEARCH').toHaveText('1')
    const cluster = page.locator('.card .card').filter({ hasText: code('C') }).filter({ hasText: code('D') })
    await expect(cluster, 'CLUSTER_FOUND').toHaveCount(1)
    // 第一行是主物料，没有动作；重复项那一行上，没有「物料：维护」的账号只看得到「申请合并」
    const primaryRow = cluster.locator('tbody tr').filter({ hasText: code('C') })
    const duplicateRow = cluster.locator('tbody tr').filter({ hasText: code('D') })
    await expect(primaryRow.locator('td').last(), 'PRIMARY_NO_ACTION').toHaveText('—')
    await expect(page.getByTestId('gov-merge'), 'NO_DIRECT_MERGE_WITHOUT_WRITE').toHaveCount(0)
    await expect(duplicateRow.getByTestId('gov-request-merge'), 'REQUEST_MERGE_LINK').toHaveAttribute(
      'href',
      `/materials/governance?tab=requests&new=merge&target=${ids.materialC}&duplicate=${ids.materialD}`,
    )
    await duplicateRow.getByTestId('gov-request-merge').click()
    await page.waitForURL(/tab=requests&new=merge&target=/)
    await expect(page.getByTestId('cr-dialog'), 'DIALOG_OPENED_BY_LINK').toBeVisible()
    await expect(page.getByTestId('cr-type'), 'TYPE_FROM_LINK').toHaveValue('merge')
    await expect(page.getByTestId('cr-target-picked'), 'PRIMARY_FROM_LINK').toContainText(code('C'))
    await expect(page.getByTestId('cr-duplicate-picked'), 'DUPLICATE_FROM_LINK').toContainText(code('D'))
    await page.getByTestId('cr-reason').fill('同一个料录了两遍')
    ids.merge = await submitDialog(page)
    await expect(rowOf(page, ids.merge), 'MERGE_ROW').toContainText(code('C'))
    await expect(rowOf(page, ids.merge), 'MERGE_ROW').toContainText(code('D'))
    await expect(rowOf(page, ids.merge), 'MERGE_ROW').toContainText('合并重复物料')
    await mine.close()

    const theirs = await session(browser, emailOf('engineer'))
    const approver = await theirs.newPage()
    await approver.goto(`${serverURL}/materials/governance?tab=requests`)
    await decide(approver, ids.merge, 'approve')
    const duplicate = (await payload.findByID({ collection: 'materials', id: ids.materialD, depth: 0, overrideAccess: true })) as { isActive: boolean }
    expect(duplicate.isActive, 'DUPLICATE_DEACTIVATED').toBe(false)
    const aliases = await payload.find({ collection: 'material-aliases', where: { material: { equals: ids.materialC } }, limit: 20, overrideAccess: true })
    expect(aliases.docs.map((doc) => doc.aliasValue), 'DUPLICATE_CODE_BECAME_ALIAS').toContain(code('D'))
    await theirs.close()
  })

  test('直接合并先弹确认框：看清主物料与重复物料再确认，合并之后重复物料停用', async ({ browser }) => {
    const theirs = await session(browser, emailOf('engineer'))
    const page = await theirs.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=duplicates&q=${encodeURIComponent(code('PAIR'))}`)
    const cluster = page.locator('.card .card').filter({ hasText: code('E') }).filter({ hasText: code('F') })
    const duplicateRow = cluster.locator('tbody tr').filter({ hasText: code('F') })
    await expect(duplicateRow.getByTestId('gov-merge'), 'DIRECT_MERGE_FOR_ENGINEER').toBeVisible()
    await expect(duplicateRow.getByTestId('gov-request-merge'), 'REQUEST_MERGE_ALSO').toBeVisible()
    await duplicateRow.getByTestId('gov-merge').click()
    const dialog = page.getByTestId('gov-merge-dialog')
    await expect(dialog, 'MERGE_CONFIRM').toBeVisible()
    await expect(dialog, 'MERGE_CONFIRM_TEXT').toContainText(code('E'))
    await expect(dialog, 'MERGE_CONFIRM_TEXT').toContainText(code('F'))
    await expect(dialog, 'MERGE_CONFIRM_TEXT').toContainText('不能撤销')
    // 先取消：什么都没动
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(dialog, 'MERGE_CONFIRM_CANCELLED').toBeHidden()
    const before = (await payload.findByID({ collection: 'materials', id: ids.materialF, depth: 0, overrideAccess: true })) as { isActive: boolean }
    expect(before.isActive, 'CANCEL_MERGES_NOTHING').toBe(true)
    // 再来一次并确认
    await duplicateRow.getByTestId('gov-merge').click()
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith('/api/materials/merge') && res.request().method() === 'POST'),
      page.getByTestId('gov-merge-confirm').click(),
    ])
    expect(response.status(), 'MERGE_STATUS').toBe(200)
    await expect(page.getByTestId('gov-merge-dialog'), 'MERGE_CONFIRM_CLOSED').toBeHidden()
    const after = (await payload.findByID({ collection: 'materials', id: ids.materialF, depth: 0, overrideAccess: true })) as { isActive: boolean }
    expect(after.isActive, 'DUPLICATE_DEACTIVATED').toBe(false)
    await theirs.close()
  })

  test('申请人不能自审：页面上没有通过 / 驳回并说明原因，接口回 403；没有维护权限的账号审批也是 403', async ({ browser }) => {
    // 物料工程师自己提一条。改的是标准名称：不依赖前面几条用例改过的字段，这一条单独跑也成立
    const theirs = await session(browser, emailOf('engineer'))
    const created = await theirs.request.post(`${serverURL}/api/materials/change-requests`, {
      data: { requestType: 'update', targetMaterialId: ids.materialA, proposedChanges: { normalizedName: `E2E 工程师自己提的 ${marker}` }, reason: '工程师自己提的' },
    })
    expect(created.status(), 'ENGINEER_SUBMIT').toBe(201)
    ids.self = String(((await created.json()) as { request: { id: string } }).request.id)
    track.requests.push(ids.self)

    const page = await theirs.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=requests`)
    const row = rowOf(page, ids.self)
    await expect(row.getByTestId('cr-approve'), 'NO_SELF_APPROVE_BUTTON').toHaveCount(0)
    await expect(row.getByTestId('cr-reject'), 'NO_SELF_REJECT_BUTTON').toHaveCount(0)
    await expect(row, 'SELF_NOTE').toContainText('你提交的申请，要由别人审批。')
    const selfDecide = await theirs.request.post(`${serverURL}/api/materials/change-requests/${ids.self}/decide`, { data: { action: 'approve' } })
    expect(selfDecide.status(), 'SELF_DECIDE_STATUS').toBe(403)
    expect(((await selfDecide.json()) as { message: string }).message, 'SELF_DECIDE_MESSAGE').toBe('不能审批自己提交的物料变更申请，请由其他物料工程师或管理员审批。')
    // 有维护权限的人看这条申请照常能批（别人的申请）
    await theirs.close()

    const mine = await session(browser, emailOf('requester'))
    const plainDecide = await mine.request.post(`${serverURL}/api/materials/change-requests/${ids.self}/decide`, { data: { action: 'approve' } })
    expect(plainDecide.status(), 'PLAIN_DECIDE_STATUS').toBe(403)
    // 只读审计员：看得到列表，没有任何审批按钮；可以提申请（有「物料：查看」）
    const audit = await session(browser, emailOf('auditor'))
    const viewer = await audit.newPage()
    await viewer.goto(`${serverURL}/materials/governance?tab=requests`)
    await expect(viewer.getByTestId('cr-panel'), 'AUDITOR_SEES_LIST').toBeVisible()
    await expect(viewer.getByTestId('cr-approve'), 'AUDITOR_NO_BUTTONS').toHaveCount(0)
    const submitted = await audit.request.post(`${serverURL}/api/materials/change-requests`, {
      data: { requestType: 'deprecate', targetMaterialId: ids.materialA, proposedChanges: {}, reason: '审计员提的' },
    })
    expect(submitted.status(), 'AUDITOR_SUBMIT').toBe(201)
    const auditorRequest = String(((await submitted.json()) as { request: { id: string } }).request.id)
    track.requests.push(auditorRequest)
    // 刚才打开的那一页是提交之前渲染的：重新打开，新提交的那一行在最前面
    await viewer.reload()
    const rowA = rowOf(viewer, auditorRequest)
    await expect(rowA, 'AUDITOR_SEES_OWN_ROW').toBeVisible()
    await expect(rowA.getByTestId('cr-approve'), 'AUDITOR_NO_BUTTON_ON_ROW').toHaveCount(0)
    await audit.close()
    await mine.close()
  })

  test('状态筛选与翻页：页签按状态筛，接口按页取', async ({ browser }) => {
    // 这一条断言的是前面几条用例留下的那几条申请（驳回的新建、通过的修改与合并、待审批的自审），整串跑时才有；单独跑不成立
    const theirs = await session(browser, emailOf('engineer'))
    const page = await theirs.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=requests`)
    const statuses = () => page.locator('tbody tr[data-status]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-status')))
    const filter = async (label: string, status: string) => {
      await page.locator('.cr-tabs a', { hasText: label }).click()
      await expect(page, `FILTER_URL_${status.toUpperCase()}`).toHaveURL(new RegExp(`status=${status}`))
      const found = await statuses()
      expect(found.length, `FILTER_${status.toUpperCase()}_NOT_EMPTY`).toBeGreaterThan(0)
      expect(found.every((value) => value === status), `FILTER_${status.toUpperCase()}`).toBe(true)
    }
    await filter('已驳回', 'rejected')
    await expect(page.locator(`tr[data-request-id="${ids.create}"]`), 'REJECTED_HAS_CREATE').toHaveCount(1)
    await filter('已通过', 'approved')
    await expect(page.locator(`tr[data-request-id="${ids.update}"]`), 'APPROVED_HAS_UPDATE').toHaveCount(1)
    await expect(page.locator(`tr[data-request-id="${ids.merge}"]`), 'APPROVED_HAS_MERGE').toHaveCount(1)
    await filter('待审批', 'pending')
    await expect(page.locator(`tr[data-request-id="${ids.self}"]`), 'PENDING_HAS_SELF').toHaveCount(1)
    await expect(page.locator(`tr[data-request-id="${ids.create}"]`), 'PENDING_HAS_NO_REJECTED').toHaveCount(0)
    await page.locator('.cr-tabs a', { hasText: '全部' }).click()
    await expect(page, 'FILTER_URL_ALL').toHaveURL(/tab=requests$/)
    await expect(page.locator(`tr[data-request-id="${ids.create}"]`), 'ALL_HAS_CREATE').toHaveCount(1)

    // 接口：每页 1 条、第 2 页；回的页码与页大小跟着参数走
    const paged = await theirs.request.get(`${serverURL}/api/materials/change-requests?status=pending&limit=1&page=2`)
    expect(paged.status(), 'PAGED_STATUS').toBe(200)
    const body = (await paged.json()) as { page: number; limit: number; total: number; requests: unknown[] }
    expect(body, 'PAGED_BODY').toMatchObject({ page: 2, limit: 1 })
    expect(body.requests, 'PAGED_SIZE').toHaveLength(1)
    expect(body.total, 'PAGED_TOTAL').toBeGreaterThanOrEqual(1)

    // 接口回的申请文档带着改之前的值（审批通过时记下的；待审批与驳回的没有，这一列不出现或者为空）
    const approvedList = await theirs.request.get(`${serverURL}/api/materials/change-requests?status=approved&limit=100`)
    expect(approvedList.status(), 'APPROVED_LIST_STATUS').toBe(200)
    const approvedBody = (await approvedList.json()) as { requests: Array<{ id: string; previousChanges?: unknown }> }
    const approvedUpdate = approvedBody.requests.find((request) => request.id === ids.update)
    expect(approvedUpdate?.previousChanges, 'API_PREVIOUS_CHANGES').toEqual({ defaultPackage: '0603', categoryNode: '' })
    const pendingList = await theirs.request.get(`${serverURL}/api/materials/change-requests?status=pending&limit=100`)
    const pendingBody = (await pendingList.json()) as { requests: Array<{ id: string; previousChanges?: unknown }> }
    expect(pendingBody.requests.find((request) => request.id === ids.self)?.previousChanges ?? null, 'API_PENDING_HAS_NO_PREVIOUS').toBeNull()
    await theirs.close()
  })

  test('权限：没有「物料：查看」的账号打不开这一页、接口 403；没登录 401', async ({ browser }) => {
    const noRead = await session(browser, emailOf('noread'))
    const page = await noRead.newPage()
    await page.goto(`${serverURL}/materials/governance`)
    await expect(page.getByText('无权查看物料治理'), 'DENIED_TITLE').toBeVisible()
    await expect(page.getByTestId('cr-panel'), 'NO_LIST').toHaveCount(0)
    expect((await noRead.request.get(`${serverURL}/api/materials/change-requests`)).status(), 'NO_READ_LIST').toBe(403)
    const post = await noRead.request.post(`${serverURL}/api/materials/change-requests`, {
      data: { requestType: 'deprecate', targetMaterialId: ids.materialA, proposedChanges: {}, reason: '不该成功' },
    })
    expect(post.status(), 'NO_READ_SUBMIT').toBe(403)

    const anonymous = await browser.newContext({ extraHTTPHeaders: clientHeaders(serverURL) })
    expect((await anonymous.request.get(`${serverURL}/api/materials/change-requests`)).status(), 'ANON_LIST').toBe(401)
    const anonymousPost = await anonymous.request.post(`${serverURL}/api/materials/change-requests`, {
      data: { requestType: 'deprecate', targetMaterialId: ids.materialA, proposedChanges: {}, reason: '不该成功' },
    })
    expect(anonymousPost.status(), 'ANON_SUBMIT').toBe(401)
    await anonymous.close()
    await noRead.close()
  })

  test('英文界面：按钮、表头、筛选、对话框都是英文；英文请求下报错也是英文', async ({ browser }, testInfo) => {
    const theirs = await session(browser, emailOf('engineer'), 'en')
    const page = await theirs.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=requests`)
    await expect(page.getByTestId('cr-new'), 'NEW_REQUEST_BUTTON').toHaveText('New request')
    await expect(page.locator('thead th'), 'HEADERS_EN').toHaveText(['Type', 'Target', 'Proposed change', 'Reason', 'Requested by', 'Actions'])
    await expect(page.locator('.cr-tabs a'), 'FILTERS_EN').toHaveText(['All', 'Pending', 'Approved', 'Rejected'])
    const row = page.locator(`tr[data-request-id="${ids.update}"]`)
    await expect(row, 'ROW_EN').toContainText('Update material')
    await expect(row, 'ROW_EN').toContainText('Approved')
    // 这一条已经通过：显示「改之前 → 改之后」，叫法是英文
    await expect(row.locator('.cr-change', { hasText: 'Default package' }), 'CHANGE_EN').toHaveText('Default package 0603 → 0805')
    await page.screenshot({ path: testInfo.outputPath('cr-list-en.png') })

    await page.getByTestId('cr-new').click()
    const dialog = page.getByTestId('cr-dialog')
    await expect(dialog.locator('h3'), 'DIALOG_TITLE_EN').toHaveText('New material change request')
    // 叫法逐个按整字核对（Category 与 Category node、Manufacturer 与 Manufacturer record 只差后缀）。
    // 这里不对整个对话框查汉字：下拉里的类目名称是业务数据
    for (const label of ['Request type', 'Material code', 'Standard name', 'Category', 'Category node', 'Manufacturer', 'Manufacturer record', 'Manufacturer PN', 'Default package', 'Lifecycle', 'Active material', 'Reason']) {
      await expect(dialog.getByText(label, { exact: true }), `LABEL_EN ${label}`).toHaveCount(1)
    }
    await page.getByTestId('cr-type').selectOption('update')
    await expect(dialog.getByText('Target material', { exact: true }), 'TARGET_LABEL_EN').toHaveCount(1)
    await expect(dialog, 'UPDATE_HINT_EN').toContainText('Only fields that differ from the current value are submitted.')
    await page.getByTestId('cr-type').selectOption('merge')
    await expect(dialog.getByText('Primary material', { exact: true }), 'PRIMARY_LABEL_EN').toHaveCount(1)
    await expect(dialog.getByText('Duplicate material', { exact: true }), 'DUPLICATE_LABEL_EN').toHaveCount(1)
    expect(await dialog.innerText(), 'NO_CJK_IN_DIALOG_MERGE').not.toMatch(CJK)
    // 前端拦截的提示也是英文（合并类型下没选主物料，按「请选择目标物料」拦）
    await page.getByTestId('cr-submit').click()
    await expect(page.getByTestId('cr-error'), 'CLIENT_ERROR_EN').toHaveText('Choose the target material.')
    await page.keyboard.press('Escape')
    await expect(dialog, 'DIALOG_CLOSED_BY_ESC').toBeHidden()

    // 重复物料页签的检索、物料详情页的两个入口
    await page.goto(`${serverURL}/materials/governance?tab=duplicates`)
    await expect(page.getByTestId('gov-dup-search'), 'DUP_SEARCH_EN').toContainText('Find duplicate clusters by manufacturer PN')
    await page.goto(`${serverURL}/materials/${ids.materialA}`)
    await expect(page.getByTestId('matd-request-update'), 'ENTRY_UPDATE_EN').toHaveText('Request a change')
    await expect(page.getByTestId('matd-request-deprecate'), 'ENTRY_DEPRECATE_EN').toHaveText('Request deactivation')

    // 英文请求下，接口的拒绝原因也是英文
    const refused = await theirs.request.post(`${serverURL}/api/materials/change-requests`, {
      data: { requestType: 'create', proposedChanges: { materialCode: code('A'), normalizedName: 'dup' }, reason: 'code taken' },
    })
    expect(refused.status(), 'CODE_TAKEN_STATUS').toBe(422)
    expect(((await refused.json()) as { message: string }).message, 'CODE_TAKEN_MESSAGE_EN').toBe(`Material code already exists: ${code('A')}.`)
    const selfDecide = await theirs.request.post(`${serverURL}/api/materials/change-requests/${ids.self}/decide`, { data: { action: 'approve' } })
    expect(((await selfDecide.json()) as { message: string }).message, 'SELF_DECIDE_MESSAGE_EN').toBe(
      'You cannot decide on a change request you submitted yourself; another material engineer or an administrator has to.',
    )
    await theirs.close()
  })

  test('手机宽度：对话框整个落在屏幕里、字段排成一栏，页头的按钮换行不撑宽页面', async ({ browser }, testInfo) => {
    const mine = await session(browser, emailOf('requester'))
    const page = await mine.newPage()
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto(`${serverURL}/materials/${ids.materialA}`)
      await expect(page.getByTestId('matd-request-update'), `ENTRY_AT_${width}`).toBeVisible()
      const pageWidth = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
      expect(pageWidth.scroll, `DETAIL_PAGE_NO_HSCROLL_AT_${width}`).toBeLessThanOrEqual(pageWidth.client)
      await page.getByTestId('matd-request-update').click()
      await page.waitForURL(/tab=requests&new=update&target=/)
      const dialog = page.getByTestId('cr-dialog')
      await expect(dialog, `DIALOG_AT_${width}`).toBeVisible()
      const box = await dialog.boundingBox()
      expect(box, `DIALOG_BOX_AT_${width}`).not.toBeNull()
      expect(box?.x ?? -1, `DIALOG_LEFT_AT_${width}`).toBeGreaterThanOrEqual(0)
      expect(box ? box.x + box.width : width + 1, `DIALOG_RIGHT_AT_${width}`).toBeLessThanOrEqual(width)
      const columns = await dialog.locator('.cr-fields').evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length)
      expect(columns, `SINGLE_COLUMN_AT_${width}`).toBe(1)
      // 提交按钮也在屏幕里
      const submitBox = await page.getByTestId('cr-submit').boundingBox()
      expect(submitBox ? submitBox.x + submitBox.width : width + 1, `SUBMIT_RIGHT_AT_${width}`).toBeLessThanOrEqual(width)
      if (width === 390) await page.screenshot({ path: testInfo.outputPath('cr-dialog-mobile-390.png') })
      await page.keyboard.press('Escape')
      await expect(dialog, `DIALOG_CLOSED_AT_${width}`).toBeHidden()
      await page.goto(`${serverURL}/materials/governance?tab=requests`)
      await expect(page.getByTestId('cr-panel'), `LIST_AT_${width}`).toBeVisible()
      const listWidth = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
      expect(listWidth.scroll, `LIST_PAGE_NO_HSCROLL_AT_${width}`).toBeLessThanOrEqual(listWidth.client)
      if (width === 390) await page.screenshot({ path: testInfo.outputPath('cr-list-mobile-390.png') })
    }
    await mine.close()
  })

  // 这几组类名此前没有对应的样式（btn… 是普通文字链接，badge… 是不带底色的文字，kpi… 的四张汇总卡片竖着排成文字块）；
  // 这里量计算后的样式，防止再丢
  test('徽标、按钮与汇总卡片确实有样式：徽标是胶囊，主按钮是品牌色，链接样式的按钮有按钮的内边距，汇总卡片排成一行', async ({ browser }) => {
    const theirs = await session(browser, emailOf('engineer'))
    // 徽标在列表每一行的状态上：单独跑这一条时前面几条用例没跑过、列表是空的，这里自己提一条（这一条单独跑也成立）。
    // 改的是标准名称，值带本套用例的标记，单独跑、整串跑都与当前值不同
    const created = await theirs.request.post(`${serverURL}/api/materials/change-requests`, {
      data: { requestType: 'update', targetMaterialId: ids.materialA, proposedChanges: { normalizedName: `E2E 量样式用 ${marker}` }, reason: '量样式用' },
    })
    expect(created.status(), 'STYLE_FIXTURE_SUBMIT').toBe(201)
    track.requests.push(String(((await created.json()) as { request: { id: string } }).request.id))
    const page = await theirs.newPage()
    await page.goto(`${serverURL}/materials/governance?tab=requests`)
    // 等这一行渲染出来再量（只等徽标出现：空列表时没有徽标，下面的定位会一直等下去）
    await expect(page.locator('tbody tr[data-request-id]').first(), 'STYLE_ROW_RENDERED').toBeVisible()
    const badge = await page.locator('.badge').first().evaluate((element) => {
      const style = getComputedStyle(element)
      return { radius: style.borderTopLeftRadius, paddingLeft: style.paddingLeft, background: style.backgroundColor }
    })
    expect(badge.radius, 'BADGE_RADIUS').toBe('999px')
    expect(badge.paddingLeft, 'BADGE_PADDING').toBe('8px')
    expect(badge.background, 'BADGE_BACKGROUND').not.toBe('rgba(0, 0, 0, 0)')
    // 汇总卡片：页头下面那四张排成网格、头两张在同一行（此前竖着排）
    const kpi = await page.locator('.kpi-grid > .kpi-card').evaluateAll((cards) => ({
      display: cards.length > 0 ? getComputedStyle(cards[0].parentElement ?? cards[0]).display : '',
      tops: cards.slice(0, 2).map((card) => Math.round(card.getBoundingClientRect().top)),
      count: cards.length,
    }))
    expect(kpi.count, 'KPI_CARDS').toBe(4)
    expect(kpi.display, 'KPI_GRID').toBe('grid')
    expect(kpi.tops[0], 'KPI_CARDS_IN_A_ROW').toBe(kpi.tops[1])
    // 主按钮的底是一条品牌色的渐变（背景图）：渐变两端的计算值里要出现品牌色
    const button = await page.getByTestId('cr-new').evaluate((element) => {
      const probe = document.createElement('span')
      probe.style.background = 'var(--brand)'
      element.parentElement?.appendChild(probe)
      const brand = getComputedStyle(probe).backgroundColor
      probe.remove()
      const style = getComputedStyle(element)
      return { image: style.backgroundImage, brand, display: style.display, paddingLeft: style.paddingLeft }
    })
    expect(button.image, 'PRIMARY_BUTTON_IS_BRAND_COLOURED').toContain(button.brand)
    // 按钮是弹性容器；放在弹性容器（页头那一行）里时 inline-flex 按规范计算成 flex，两种都算
    expect(['flex', 'inline-flex'], 'PRIMARY_BUTTON_LAYOUT').toContain(button.display)
    await page.goto(`${serverURL}/materials`)
    const link = await page.locator('a.button[href="/materials/governance"]').evaluate((element) => {
      const style = getComputedStyle(element)
      return { display: style.display, paddingLeft: style.paddingLeft, text: element.textContent?.trim() }
    })
    expect(['flex', 'inline-flex'], 'LINK_BUTTON_LAYOUT').toContain(link.display)
    expect(link.paddingLeft, 'LINK_BUTTON_PADDING').toBe('11px')
    expect(link.text, 'LINK_BUTTON_TEXT').toBe('数据治理与类目')
    await theirs.close()
  })
})
