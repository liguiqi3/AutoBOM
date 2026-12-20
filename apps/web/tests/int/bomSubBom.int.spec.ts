// @vitest-environment node
import type { Job } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import config from '@/payload.config'
import { translatorFor } from '@/i18n/language'
import { deniedMessage } from '@/lib/access/policy'
import type { DataScope, Permission } from '@/lib/access/permissions'
import { lockInTransaction, withAdvisoryLock } from '@/lib/db/advisoryLock'
import { getDbPool } from '@/lib/db/pool'
import { runInTransaction } from '@/lib/payload/transaction'
import { getObjectBuffer } from '@/lib/storage/objectStorage'
import {
  deleteBomFile,
  loadBomSubBoms,
  mergeBomFiles,
  setRowSubBom,
  splitBomFile,
  SUB_BOM_GRAPH_LOCK_CLASS_ID,
  SUB_BOM_GRAPH_LOCK_KEY,
  transitionBomLifecycle,
} from '@/modules/bom'
import { assessRollback, rollbackBlockMessage } from '@/modules/conversion'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { computeQuotation, createQuotation, loadQuotationCompare, loadQuotationSources, processQuotationExport, repriceQuotation } from '@/modules/quotation'
import { decideRows } from '@/modules/review'
import type { User } from '@/payload-types'

// 多级 BOM（清单第 164 节，真实数据库）：行引用子 BOM 的核对写在集合的变更钩子里，所以后台、REST 与工作台走的是同一道关；
// 删除与回滚的守卫；从工作台设置引用的权限与数据范围；报价时按层级把成本滚上来；两次计价之间按「BOM 行 + 它上面各行」配对；
// 两个版本的导出。夹具与「成本与报价」那份用例相同（见 helpers/seedQuotableBom）。
// 用例自建的记录全部按 ID 清理；绕过钩子直接改库的几处（别的客户的子 BOM、成环、层数超限）在同一个用例里改回去

type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'

const statusError = (status: number) => ({ status })
const MISSING_ID = '00000000-0000-4000-8000-000000000000'
const FROZEN = '这份 BOM 已冻结，不能修改；请先解冻后再操作。'
const CYCLE = '这样引用会形成循环：这份子 BOM 往下展开会回到当前的 BOM。'
const SELF = '这一行所在的 BOM 不能引用自己作子 BOM。'
const OTHER_CUSTOMER = '子 BOM 必须与这一行属于同一个客户。'
const TOO_DEEP = '子 BOM 最多嵌套 10 层。'

describe('多级 BOM：子 BOM 的引用与成本滚动', () => {
  let payload: Payload
  const marker = `sb-${Date.now().toString(36)}`
  const track: QuotableTrack = emptyQuotableTrack()
  const jobs: string[] = []
  let engineer: Account
  // 报价的那一份、它的子 BOM（同一个客户）、另一个客户的 BOM（查成环与层数时当根，不带进前两份的报价）
  let root: QuotableSeed
  let sub: QuotableSeed
  let foreign: QuotableSeed
  let quotationId = ''
  // root 的第 5 行：引用 sub 的子装配
  let asmRowId = ''
  // 另一个客户名下连着引用的一串轻量 BOM：c1 → c2 → … → c10，foreign 的第 20 行引用 c1
  const chain: string[] = []
  const chainRows: string[] = []
  let foreignRowId = ''
  let counter = 0

  const subLabel = () => `${marker}-sub-v1`

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  // 自定义角色 + 账号：角色只有给定的权限点与数据范围
  const account = async (permissions: Permission[], dataScope: DataScope = 'all', accessibleCustomers: string[] = []) => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `子 BOM 用例 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope, isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: { email: `sb-${marker}-${counter}@autobom.test`, password: PASSWORD, role: role.id, status: 'active', _verified: true, accessibleCustomers },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }

  // 一份一行都没有的轻量 BOM（不带物料与匹配运行）：查层数、成环、删除守卫用
  const lightBom = async (customerId: string, suffix: string) => {
    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-${suffix}.xlsx`, originalFilename: `${marker}-${suffix}.xlsx`, size: 128, sha256: `${marker}-${suffix}`, storageKey: `int/${marker}-${suffix}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    track.stored.push(String(stored.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: String(stored.id), customer: customerId, versionLabel: `${marker}-${suffix}`, hash: `${marker}-${suffix}`, parseStatus: 'completed' },
      overrideAccess: true,
    })
    track.bomFiles.push(String(bomFile.id))
    return String(bomFile.id)
  }
  // 一行已确认的行（没有物料，报价里是未匹配）
  const row = async (bomFileId: string, customerId: string, rowNo: number, data: Record<string, unknown> = {}) => {
    const created = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFileId, customer: customerId, rowNo, rawData: { rowNo, 数量: 1 }, description: `行 ${rowNo}`, qty: 1, refdes: `X${rowNo}`, currentStatus: 'confirmed', ...data },
      overrideAccess: true,
    })
    track.rows.push(String(created.id))
    return String(created.id)
  }
  // 绕过钩子直接改引用：保存时拦得下的几种情况（别的客户、成环、层数超限）只有这样才能造出来，用来看报价那一头的第二道关
  const linkSql = (rowId: string, subBomId: string | null) => getDbPool().query('UPDATE bom_rows SET sub_bom_id = $2::uuid WHERE id = $1::uuid', [rowId, subBomId])
  const forget = async (rowId: string) => {
    await payload.update({ collection: 'bom-rows', id: rowId, data: { subBom: null }, overrideAccess: true })
    await payload.delete({ collection: 'bom-rows', id: rowId, overrideAccess: true })
  }

  const quotation = async (id: string) => payload.findByID({ collection: 'quotations', id, depth: 0, overrideAccess: true })
  const compare = (id: string, ends: { from?: number; to?: number } = {}) => loadQuotationCompare(payload, { id, user: engineer, ...ends })
  // 第几次计价存下来的明细（计价记录里的快照是 JSON，数字读回来还是数字）：
  // [序号, 层级, 父行的序号, 累计数量, 引用的子 BOM, 计价结果, 单位成本, 单价, 行成本, 行金额]
  const itemsOfRevision = async (id: string, revisionNo: number) => {
    const found = await payload.find({ collection: 'quotation-revisions', where: { and: [{ quotation: { equals: id } }, { revisionNo: { equals: revisionNo } }] }, limit: 1, depth: 0, overrideAccess: true })
    return (found.docs[0].items as Array<Record<string, unknown>>).map((item) => [
      item.lineNo,
      item.level,
      item.parentLine,
      item.qty,
      item.subBom,
      item.pricingStatus,
      item.unitCost,
      item.unitPrice,
      item.costExtended,
      item.extendedPrice,
    ])
  }
  const priceItem = async (data: { priceList: string; material: string; materialCode?: string; unit: string; moq?: number; leadTimeDays?: number; tiers: Array<{ minQty: number; unitPrice: number }> }) => {
    const item = await payload.create({ collection: 'price-items', data, overrideAccess: true })
    track.priceItems.push(String(item.id))
  }
  const fakeJob = <T extends object>(data: T) => ({ data, updateProgress: async () => undefined }) as unknown as Job<T>

  beforeAll(async () => {
    payload = await getPayload({ config })
    const user = await payload.create({
      collection: 'users',
      data: { email: `sb-${marker}-engineer@autobom.test`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    engineer = await doc(String(user.id))
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const first = await seedQuotableBom(payload, { marker, reviewedBy: String(engineer.id), ruleVersionId })
    const second = await seedQuotableBom(payload, { marker: `${marker}-sub`, reviewedBy: String(engineer.id), ruleVersionId, customerId: first.seed.customerId })
    const third = await seedQuotableBom(payload, { marker: `${marker}-foreign`, reviewedBy: String(engineer.id), ruleVersionId })
    root = first.seed
    sub = second.seed
    foreign = third.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...first.track[key], ...second.track[key], ...third.track[key])
  }, 120_000)

  afterAll(async () => {
    // 冻结与解冻在夹具的 BOM 上留下状态流转记录（外键是删目标即置空，不先删会留下没有 BOM 的记录）：先查出 ID 再按 ID 删
    const pool = getDbPool()
    const own = await pool.query('SELECT id FROM bom_status_transitions WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
    if (own.rows.length > 0) await pool.query('DELETE FROM bom_status_transitions WHERE id = ANY($1::uuid[])', [own.rows.map((row) => row.id)])
    await cleanupQuotableBom(pool, track)
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobs])
  })

  it('保存时核对引用：子 BOM 不存在、引用自己所在的 BOM、别的客户的 BOM 都拒绝；没变的照常放行', async () => {
    const create = (data: Record<string, unknown>) =>
      payload.create({ collection: 'bom-rows', data: { bomFile: root.bomFileId, customer: root.customerId, rowNo: 10, rawData: { rowNo: 10, 数量: 1 }, qty: 1, currentStatus: 'confirmed', ...data }, overrideAccess: true })
    await expect(create({ subBom: MISSING_ID })).rejects.toMatchObject({ ...statusError(422), message: '子 BOM 不存在。' })
    await expect(create({ subBom: root.bomFileId })).rejects.toMatchObject({ ...statusError(422), message: SELF })
    await expect(create({ subBom: foreign.bomFileId })).rejects.toMatchObject({ ...statusError(422), message: OTHER_CUSTOMER })
    // 没有引用的行，表单把空的引用一起提交：不是改动，放行
    const plain = await create({})
    track.rows.push(String(plain.id))
    await payload.update({ collection: 'bom-rows', id: plain.id, data: { qty: 2, subBom: null }, overrideAccess: true })
    // 设置之后：同一个值再提交一次是放行；取消引用不用核对
    await payload.update({ collection: 'bom-rows', id: plain.id, data: { subBom: sub.bomFileId }, overrideAccess: true })
    await payload.update({ collection: 'bom-rows', id: plain.id, data: { qty: 3, subBom: sub.bomFileId }, overrideAccess: true })
    await payload.update({ collection: 'bom-rows', id: plain.id, data: { subBom: null }, overrideAccess: true })
    const after = await payload.findByID({ collection: 'bom-rows', id: plain.id, depth: 0, overrideAccess: true })
    expect(after.qty).toBe(3)
    expect(after.subBom ?? null).toBeNull()
    await payload.delete({ collection: 'bom-rows', id: plain.id, overrideAccess: true })
  })

  it('成环与层数：A 引用 B 之后 B 不能反过来引用 A；连到第 11 层的那一步被拦下，去掉最后一环之后能存下', async () => {
    const customer = foreign.customerId
    // 从最底下往上建：每一环保存时往下都很短，都能存下。建好之后 c1 → c2 → … → c10
    for (let index = 10; index >= 1; index -= 1) {
      chain[index] = await lightBom(customer, `c${index}`)
      chainRows[index] = await row(chain[index], customer, 1, index < 10 ? { subBom: chain[index + 1] } : {})
    }
    foreignRowId = await row(foreign.bomFileId, customer, 20)
    // foreign 在第 1 层、c10 在第 11 层
    await expect(payload.update({ collection: 'bom-rows', id: foreignRowId, data: { subBom: chain[1] }, overrideAccess: true })).rejects.toMatchObject({ ...statusError(422), message: TOO_DEEP })
    // 去掉最后一环：连同 foreign 一共 10 层
    await payload.update({ collection: 'bom-rows', id: chainRows[9], data: { subBom: null }, overrideAccess: true })
    await payload.update({ collection: 'bom-rows', id: foreignRowId, data: { subBom: chain[1] }, overrideAccess: true })
    expect((await loadQuotationSources(payload, foreign.bomFileId))?.levels).toBe(10)

    // 成环：foreign 的行引用 a 之后，a 的行不能反过来引用 foreign
    const a = await lightBom(customer, 'a')
    const aRow = await row(a, customer, 1)
    await payload.update({ collection: 'bom-rows', id: foreignRowId, data: { subBom: a }, overrideAccess: true })
    await expect(payload.update({ collection: 'bom-rows', id: aRow, data: { subBom: foreign.bomFileId }, overrideAccess: true })).rejects.toMatchObject({ ...statusError(422), message: CYCLE })
    // 隔着好几层一样拦下：c9 的行引用 foreign
    await payload.update({ collection: 'bom-rows', id: foreignRowId, data: { subBom: chain[1] }, overrideAccess: true })
    await expect(payload.update({ collection: 'bom-rows', id: chainRows[9], data: { subBom: foreign.bomFileId }, overrideAccess: true })).rejects.toMatchObject({ ...statusError(422), message: CYCLE })
  })

  it('从工作台设置引用：没登录、没有权限、范围外、行不属于这份 BOM 都拒绝；设置与取消各记一条审计，没变的不记', async () => {
    const stranger = await account(['materials.read'])
    const scoped = await account(['data.maintain'], 'customers', [foreign.customerId])
    const target = await row(root.bomFileId, root.customerId, 5, { qty: 2, refdes: 'U1', description: '电源板组件' })
    asmRowId = target

    await expect(setRowSubBom(payload, { bomFileId: root.bomFileId, rowId: target, subBomId: sub.bomFileId, user: null })).rejects.toMatchObject({
      ...statusError(401),
      message: '请先登录后再设置子 BOM。',
    })
    await expect(setRowSubBom(payload, { bomFileId: root.bomFileId, rowId: target, subBomId: sub.bomFileId, user: stranger })).rejects.toMatchObject({
      ...statusError(403),
      message: expect.stringContaining(deniedMessage('data.maintain')),
    })
    // 范围外的 BOM 与不存在的一样是 404
    await expect(setRowSubBom(payload, { bomFileId: root.bomFileId, rowId: target, subBomId: sub.bomFileId, user: scoped })).rejects.toMatchObject(statusError(404))
    await expect(setRowSubBom(payload, { bomFileId: root.bomFileId, rowId: sub.rowIds.priced, subBomId: sub.bomFileId, user: engineer })).rejects.toMatchObject({
      ...statusError(404),
      message: 'BOM 行不存在。',
    })
    // 引用本身的核对与在后台改这一行是同一道关
    await expect(setRowSubBom(payload, { bomFileId: root.bomFileId, rowId: target, subBomId: root.bomFileId, user: engineer })).rejects.toMatchObject({ ...statusError(422), message: SELF })
    await expect(setRowSubBom(payload, { bomFileId: root.bomFileId, rowId: target, subBomId: foreign.bomFileId, user: engineer })).rejects.toMatchObject({ ...statusError(422), message: OTHER_CUSTOMER })

    const set = { bomFileId: root.bomFileId, rowId: target, user: engineer }
    expect(await setRowSubBom(payload, { ...set, subBomId: sub.bomFileId })).toEqual({ rowId: target, subBomId: sub.bomFileId, previousSubBomId: null, changed: true })
    expect(await setRowSubBom(payload, { ...set, subBomId: sub.bomFileId })).toEqual({ rowId: target, subBomId: sub.bomFileId, previousSubBomId: sub.bomFileId, changed: false })
    expect(await setRowSubBom(payload, { ...set, subBomId: null })).toEqual({ rowId: target, subBomId: null, previousSubBomId: sub.bomFileId, changed: true })
    expect(await setRowSubBom(payload, { ...set, subBomId: sub.bomFileId })).toMatchObject({ changed: true })

    const audits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: target } }, { action: { in: ['bom_row_sub_bom_set', 'bom_row_sub_bom_cleared'] } }] },
      limit: 20,
      depth: 0,
      overrideAccess: true,
      sort: 'createdAt',
    })
    const subBomIdOf = (value: unknown) => ((value as { subBomId: string | null } | null | undefined)?.subBomId ?? null)
    expect(audits.docs.map((entry) => [entry.action, subBomIdOf(entry.beforeData), subBomIdOf(entry.afterData)])).toEqual([
      ['bom_row_sub_bom_set', null, sub.bomFileId],
      ['bom_row_sub_bom_cleared', sub.bomFileId, null],
      ['bom_row_sub_bom_set', null, sub.bomFileId],
    ])

    // 详情页那一栏读出来的：这一份 BOM 里引用了子 BOM 的行、可选的子 BOM（同一个客户、不含自己）；子 BOM 那一边读出谁引用了它
    const view = await loadBomSubBoms(payload, { bomFileId: root.bomFileId, user: engineer })
    expect(view).toMatchObject({ canMaintain: true, maxLevels: 10 })
    expect(view.rows.map((entry) => [entry.rowId, entry.rowNo, entry.qty, entry.subBom?.id, entry.subBom?.versionLabel, entry.subBom?.parseStatus])).toEqual([[target, 5, 2, sub.bomFileId, subLabel(), 'completed']])
    expect(view.usages).toEqual([])
    const optionIds = view.options.map((option) => option.id)
    expect(optionIds).toContain(sub.bomFileId)
    expect(optionIds).not.toContain(root.bomFileId)
    expect(optionIds).not.toContain(foreign.bomFileId)
    const used = await loadBomSubBoms(payload, { bomFileId: sub.bomFileId, user: engineer })
    expect(used.rows).toEqual([])
    expect(used.usages).toEqual([{ bomFileId: root.bomFileId, versionLabel: `${marker}-v1`, rowId: target, rowNo: 5 }])
    // 只读的账号不出设置的入口，也就不去读可选的子 BOM；范围外的与不存在一样是 404
    const viewer = await account(['bom.read'])
    expect(await loadBomSubBoms(payload, { bomFileId: root.bomFileId, user: viewer })).toMatchObject({ canMaintain: false, options: [] })
    expect((await loadBomSubBoms(payload, { bomFileId: root.bomFileId, user: viewer })).rows).toHaveLength(1)
    await expect(loadBomSubBoms(payload, { bomFileId: root.bomFileId, user: scoped })).rejects.toMatchObject(statusError(404))
    await expect(loadBomSubBoms(payload, { bomFileId: MISSING_ID, user: engineer })).rejects.toMatchObject(statusError(404))
  })

  // 「从这份子 BOM 往下查引用」的那一次查询（核对引用时走的）
  const walkQuery = (args: unknown) => {
    const { collection, where } = (args ?? {}) as { collection?: string; where?: { and?: Array<{ bomFile?: { in?: unknown } }> } }
    return collection === 'bom-rows' && Array.isArray(where?.and?.[0]?.bomFile?.in)
  }
  // 让两个请求都走到「从这份子 BOM 往下查引用」那一步才放行，各等对方至多两秒。只靠时序的话，后到的那个常常在先到的提交之后才查，
  // 不排队也碰巧只成立一个。排队的时候第二个请求根本到不了这一步（它在等锁），第一个等满两秒再走
  const gateBothWalks = () => {
    const realFind = payload.find.bind(payload) as (args: never) => Promise<unknown>
    let arrived = 0
    let release: () => void = () => undefined
    const bothArrived = new Promise<void>((resolve) => {
      release = resolve
    })
    const spy = vi.spyOn(payload, 'find').mockImplementation((async (args: never) => {
      const result = await realFind(args)
      if (walkQuery(args)) {
        arrived += 1
        if (arrived >= 2) release()
        await Promise.race([bothArrived, new Promise<void>((resolve) => setTimeout(resolve, 2000))])
      }
      return result
    }) as never)
    return { spy, arrived: () => arrived }
  }
  // 两个同时到达的请求都查过引用（第二个是在第一个提交之后才查的）；成立的只有一个，另一个因为成环被拒；引用图里没有环
  const expectOnlyOneWins = async (results: PromiseSettledResult<unknown>[], arrived: number, rows: [string, string], boms: [string, string]) => {
    expect(arrived).toBe(2)
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((result) => result.status === 'rejected') as Array<PromiseRejectedResult>
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({ ...statusError(422), message: CYCLE })
    const [firstRow, secondRow] = await Promise.all(
      rows.map((id) => payload.findByID({ collection: 'bom-rows', id, depth: 0, overrideAccess: true })),
    )
    expect([firstRow.subBom, secondRow.subBom].filter(Boolean)).toHaveLength(1)
    for (const bomFileId of boms) expect(await loadQuotationSources(payload, bomFileId)).not.toBeNull()
  }

  it('两份 BOM 互相引用同时到达（工作台）：排成队之后只成立一个，不会留下一个环', async () => {
    // 两份彼此还没有引用的轻量 BOM。不能拿 root 与 sub 来试：前面的用例已经让 root 的子装配那一行引用了 sub，
    // 反过来的那一个请求本来就成环，验不到排队
    const one = await lightBom(root.customerId, 'race-a')
    const two = await lightBom(root.customerId, 'race-b')
    const first = await row(one, root.customerId, 1)
    const second = await row(two, root.customerId, 1)
    const { spy, arrived } = gateBothWalks()
    const results = await Promise.allSettled([
      setRowSubBom(payload, { bomFileId: one, rowId: first, subBomId: two, user: engineer }),
      setRowSubBom(payload, { bomFileId: two, rowId: second, subBomId: one, user: engineer }),
    ]).finally(() => spy.mockRestore())
    await expectOnlyOneWins(results, arrived(), [first, second], [one, two])
    await forget(first)
    await forget(second)
  })

  it('后台表单与 Payload REST 的保存也排队（清单第 168 节）：两份 BOM 互相引用的两个保存同时到达，只成立一个', async () => {
    // 后台表单与 Payload REST 保存 BOM 行，走的都是不带工作台那把会话锁的 Local API 保存：核对在变更钩子里，锁也在那里取
    const one = await lightBom(root.customerId, 'rest-a')
    const two = await lightBom(root.customerId, 'rest-b')
    const first = await row(one, root.customerId, 1)
    const second = await row(two, root.customerId, 1)
    const { spy, arrived } = gateBothWalks()
    const results = await Promise.allSettled([
      payload.update({ collection: 'bom-rows', id: first, data: { subBom: two }, overrideAccess: true }),
      payload.update({ collection: 'bom-rows', id: second, data: { subBom: one }, overrideAccess: true }),
    ]).finally(() => spy.mockRestore())
    await expectOnlyOneWins(results, arrived(), [first, second], [one, two])
    // 排队的那一个已经放开：先成立的那一个引用取消之后，另一个方向能存下
    const [firstRow] = await Promise.all(
      [first, second].map((id) => payload.findByID({ collection: 'bom-rows', id, depth: 0, overrideAccess: true })),
    )
    const firstWon = Boolean(firstRow.subBom)
    await payload.update({ collection: 'bom-rows', id: firstWon ? first : second, data: { subBom: null }, overrideAccess: true })
    await payload.update({ collection: 'bom-rows', id: firstWon ? second : first, data: { subBom: firstWon ? one : two }, overrideAccess: true })
    expect((await loadQuotationSources(payload, firstWon ? two : one))?.levels).toBe(2)
    await forget(first)
    await forget(second)
  })

  it('锁握到提交：核对与写入都做完、还没提交的那一段里，另一个保存走不到核对；提交之后它才核对出成环', async () => {
    const one = await lightBom(root.customerId, 'held-a')
    const two = await lightBom(root.customerId, 'held-b')
    const first = await row(one, root.customerId, 1)
    const second = await row(two, root.customerId, 1)
    const realFind = payload.find.bind(payload) as (args: never) => Promise<unknown>
    const realUpdateOne = payload.db.updateOne.bind(payload.db) as (args: never) => Promise<unknown>
    let walks = 0
    const spyFind = vi.spyOn(payload, 'find').mockImplementation((async (args: never) => {
      const result = await realFind(args)
      if (walkQuery(args)) walks += 1
      return result
    }) as never)
    // 第一个保存把这一行写进事务时停住（核对与写入都做完、还没提交；BOM 行的保存不写审计，所以停在适配器的写入上），最多停一秒半
    let parked = false
    let resume: () => void = () => undefined
    let announce: () => void = () => undefined
    const resumed = new Promise<void>((resolve) => {
      resume = resolve
    })
    const parkStarted = new Promise<void>((resolve) => {
      announce = resolve
    })
    const spyUpdate = vi.spyOn(payload.db, 'updateOne').mockImplementation((async (args: never) => {
      const result = await realUpdateOne(args)
      if (!parked) {
        parked = true
        announce()
        await Promise.race([resumed, new Promise<void>((resolve) => setTimeout(resolve, 1500))])
      }
      return result
    }) as never)
    try {
      const saving = payload.update({ collection: 'bom-rows', id: first, data: { subBom: two }, overrideAccess: true })
      const started = await Promise.race([parkStarted.then(() => 'parked'), new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 5000))])
      expect(started).toBe('parked')
      expect(walks).toBe(1)
      const other = payload.update({ collection: 'bom-rows', id: second, data: { subBom: one }, overrideAccess: true })
      // 停着的这半秒里，另一个保存走不到核对（它在等锁）
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(walks).toBe(1)
      resume()
      const results = await Promise.allSettled([saving, other])
      expect(walks).toBe(2)
      const rejected = results.filter((result) => result.status === 'rejected') as Array<PromiseRejectedResult>
      expect(rejected).toHaveLength(1)
      expect(rejected[0].reason).toMatchObject({ ...statusError(422), message: CYCLE })
      expect(await loadQuotationSources(payload, one)).not.toBeNull()
      expect(await loadQuotationSources(payload, two)).not.toBeNull()
    } finally {
      resume()
      spyFind.mockRestore()
      spyUpdate.mockRestore()
    }
    await forget(first)
    await forget(second)
  })

  it('引用图上的锁取在事务上：提交之前别的连接拿不到它（会话级的也不行），提交或回滚之后才拿得到', async () => {
    const pool = getDbPool()
    // 试锁与放开用同一条连接（会话级的锁只在取它的那条连接上放得开）
    const client = await pool.connect()
    const tryLock = async () =>
      ((await client.query('SELECT pg_try_advisory_lock($1::int, hashtext($2::text)) AS ok', [SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY])).rows[0].ok as boolean)
    const unlockAll = () => client.query('SELECT pg_advisory_unlock_all()')
    // 别的用例文件可能正好在设置引用：放开之后的「拿得到」最多等三秒
    const freeWithin = async () => {
      for (const until = Date.now() + 3000; ; ) {
        if (await tryLock()) return true
        if (Date.now() > until) return false
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    try {
      await runInTransaction(payload, async (req) => {
        expect(await lockInTransaction(payload, req, SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY)).toBe(true)
        expect(await tryLock()).toBe(false)
        // 同一个事务里再取一次不会等自己（工作台先取、钩子里再取）
        expect(await lockInTransaction(payload, req, SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY)).toBe(true)
        // 与会话级的是同一把锁：另一条连接上的 withAdvisoryLock 在事务提交之前拿不到。
        // 同一次请求里先 withAdvisoryLock 再写引用，就会在这把锁上自己等自己——所以工作台那一路不再取会话锁
        const session = await Promise.race([
          withAdvisoryLock(SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY, async () => 'got').catch((error: unknown) => `error: ${String(error)}`),
          new Promise<string>((resolve) => setTimeout(() => resolve('waiting'), 400)),
        ])
        expect(session).toBe('waiting')
      })
      expect(await freeWithin()).toBe(true)
      await unlockAll()
      await expect(
        runInTransaction(payload, async (req) => {
          await lockInTransaction(payload, req, SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY)
          throw new Error('回滚')
        }),
      ).rejects.toThrow('回滚')
      expect(await freeWithin()).toBe(true)
    } finally {
      await unlockAll().catch(() => undefined)
      client.release()
    }
  })

  it('引用没变的保存不写这一列：原样提交的旧值不会把另一个保存刚改过的引用盖回去', async () => {
    const older = await lightBom(root.customerId, 'older')
    const home = await lightBom(root.customerId, 'stale')
    const holder = await row(home, root.customerId, 1)
    await payload.update({ collection: 'bom-rows', id: holder, data: { subBom: older }, overrideAccess: true })
    await payload.update({ collection: 'bom-rows', id: holder, data: { subBom: sub.bomFileId }, overrideAccess: true })
    // 模拟「保存开始时读出来的还是旧值」：保存读这一行时让它读到更早的那一份引用，提交的数据里带的也是那一份
    // （库里现在是 sub：读出来之后、保存之前，另一个保存把引用改了）。保存开始时的那一次读在适配器的 findOne 上，按条件查这一行
    const realFindOne = payload.db.findOne.bind(payload.db) as (args: never) => Promise<unknown>
    const spy = vi.spyOn(payload.db, 'findOne').mockImplementation((async (args: never) => {
      const found = await realFindOne(args)
      const { collection, where } = (args ?? {}) as { collection?: string; where?: unknown }
      return collection === 'bom-rows' && JSON.stringify(where)?.includes(holder) ? { ...(found as object), subBom: older } : found
    }) as never)
    try {
      await payload.update({ collection: 'bom-rows', id: holder, data: { qty: 5, subBom: older }, overrideAccess: true })
    } finally {
      spy.mockRestore()
    }
    const after = await payload.findByID({ collection: 'bom-rows', id: holder, depth: 0, overrideAccess: true })
    expect(String(after.subBom)).toBe(sub.bomFileId)
    expect(after.qty).toBe(5)
    await forget(holder)
  })

  it('同一行上的两个设置同时到达（工作台）：排成队，后到的那个记下的「改之前是哪一份」是先提交的那个写入的', async () => {
    const one = await lightBom(root.customerId, 'same-a')
    const two = await lightBom(root.customerId, 'same-b')
    const home = await lightBom(root.customerId, 'same-home')
    const target = await row(home, root.customerId, 1)
    // 让两个请求都读过这一行才放行，各等对方至多两秒。不排队时两个都读到「还没有引用」；排队的时候第二个在锁上，
    // 到不了这一步，第一个等满两秒再走，第二个读到的是它提交之后的值
    const realFindByID = payload.findByID.bind(payload) as (args: never) => Promise<unknown>
    let arrived = 0
    let release: () => void = () => undefined
    const bothArrived = new Promise<void>((resolve) => {
      release = resolve
    })
    const rowRead = (args: unknown) => {
      const { collection, id } = (args ?? {}) as { collection?: string; id?: unknown }
      return collection === 'bom-rows' && String(id) === target
    }
    const spy = vi.spyOn(payload, 'findByID').mockImplementation((async (args: never) => {
      const result = await realFindByID(args)
      if (rowRead(args)) {
        arrived += 1
        if (arrived >= 2) release()
        await Promise.race([bothArrived, new Promise<void>((resolve) => setTimeout(resolve, 2000))])
      }
      return result
    }) as never)
    const results = await Promise.allSettled([
      setRowSubBom(payload, { bomFileId: home, rowId: target, subBomId: one, user: engineer }),
      setRowSubBom(payload, { bomFileId: home, rowId: target, subBomId: two, user: engineer }),
    ]).finally(() => spy.mockRestore())
    expect(arrived).toBe(2)
    const done = results.map((result) => (result.status === 'fulfilled' ? result.value : null))
    expect(done[0]).not.toBeNull()
    expect(done[1]).not.toBeNull()
    // 先提交的那个：改之前没有引用；后到的那个：改之前是先提交的那个写入的
    const first = done.find((result) => result?.previousSubBomId === null)
    const second = done.find((result) => result?.previousSubBomId !== null)
    expect(first).toMatchObject({ changed: true })
    expect(second).toMatchObject({ changed: true, previousSubBomId: first?.subBomId })
    // 留在行上的是后提交的那个
    const after = await payload.findByID({ collection: 'bom-rows', id: target, depth: 0, overrideAccess: true })
    expect(String(after.subBom)).toBe(second?.subBomId)
    // 审计里的「改之前」与结果一致
    const audits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetType: { equals: 'bom-rows' } }, { targetId: { equals: target } }, { action: { equals: 'bom_row_sub_bom_set' } }] },
      sort: 'createdAt',
      depth: 0,
      overrideAccess: true,
    })
    expect(audits.totalDocs).toBe(2)
    expect(audits.docs.map((audit) => (audit.beforeData as { subBomId: string | null } | undefined)?.subBomId ?? null).sort()).toEqual([null, first?.subBomId].sort())
    await forget(target)
  })

  it('冻结的 BOM 不改引用：设置与取消都拒绝；解冻之后可以', async () => {
    const holder = await row(root.bomFileId, root.customerId, 7, { subBom: sub.bomFileId })
    await transitionBomLifecycle(payload, { bomFileId: root.bomFileId, user: engineer, action: 'freeze', note: '等客户确认子装配' })
    try {
      await expect(setRowSubBom(payload, { bomFileId: root.bomFileId, rowId: asmRowId, subBomId: null, user: engineer })).rejects.toMatchObject({ ...statusError(422), message: FROZEN })
      await expect(payload.update({ collection: 'bom-rows', id: holder, data: { subBom: foreign.bomFileId }, overrideAccess: true })).rejects.toMatchObject({ ...statusError(422), message: FROZEN })
      await expect(payload.update({ collection: 'bom-rows', id: holder, data: { subBom: null }, overrideAccess: true })).rejects.toMatchObject({ ...statusError(422), message: FROZEN })
      // 没变的照常放行：不改引用的保存（数量）与把现在的值原样再提交一次
      await payload.update({ collection: 'bom-rows', id: holder, data: { qty: 4 }, overrideAccess: true })
      await payload.update({ collection: 'bom-rows', id: holder, data: { subBom: sub.bomFileId }, overrideAccess: true })
    } finally {
      await transitionBomLifecycle(payload, { bomFileId: root.bomFileId, user: engineer, action: 'unfreeze' })
    }
    await payload.update({ collection: 'bom-rows', id: holder, data: { subBom: null }, overrideAccess: true })
    await payload.delete({ collection: 'bom-rows', id: holder, overrideAccess: true })
  })

  it('报价：引用子 BOM 的那一行带着子 BOM 的行，成本从它们滚上来，加价只在这一行上算一次', async () => {
    // 子 BOM 里待确认的那一行不进报价（忽略掉）；原先缺价的物料补上价（4 元一个）。这样子装配的两行都有成本
    await decideRows(payload, { bomFileId: sub.bomFileId, user: engineer, action: 'ignore_row', rowIds: [sub.rowIds.open] })
    await priceItem({ priceList: sub.priceListId, material: sub.unpricedMaterialId, materialCode: `${marker}-sub-B`, unit: 'PCS', moq: 1, leadTimeDays: 7, tiers: [{ minQty: 1, unitPrice: 4 }] })

    const created = await createQuotation(payload, { bomFileId: root.bomFileId, user: engineer })
    track.quotations.push(created.id)
    quotationId = created.id
    // 明细先父后子：子装配那一行（2 个）的单位成本 = 10 个 × 10 元 + 5 个 × 4 元；子 BOM 的行记着累计数量（各乘 2）与父行的序号
    expect(await itemsOfRevision(quotationId, 1)).toEqual([
      [1, 1, null, 10, null, 'priced', 10, 11.5, 100, 115],
      [2, 1, null, 5, null, 'no_price', null, null, null, null],
      [3, 1, null, 3, null, 'no_price', null, null, null, null],
      [4, 1, null, 2, sub.bomFileId, 'priced', 120, 138, 240, 276],
      [5, 2, 4, 20, null, 'priced', 10, 11.5, 200, 230],
      [6, 2, 4, 10, null, 'priced', 4, 4.6, 40, 46],
    ])
    const record = await quotation(quotationId)
    // 报价的那一份不是自己的子 BOM：曾经被重复读进子 BOM 里，各层合计的行数把它数了两遍
    expect((await loadQuotationSources(payload, root.bomFileId))?.subs.has(root.bomFileId)).toBe(false)
    expect(record).toMatchObject({ itemCount: 6, noPriceCount: 2, unmatchedCount: 0, openRows: 1 })
    expect([Number(record.materialCost), Number(record.subtotal), Number(record.taxAmount), Number(record.totalAmount)]).toEqual([340, 391, 50.83, 441.83])
    // 第三行已匹配待确认：按当前候选先算，候选没有价，所以是缺价。材料成本只数不是子装配的行（100 + 200 + 40），
    // 小计只数第一层（115 + 276）；缺价、未匹配的行数也只数第一层
    expect(record.summary).toMatchObject({
      materialCost: 340,
      subtotal: 391,
      itemCount: 6,
      pricedCount: 2,
      noPriceCount: 2,
      unmatchedCount: 0,
      // root 的第 4 行、子 BOM 的第 3、4 行不进报价
      excludedCount: 3,
      levelCount: 2,
      subBomCount: 1,
      costByLevel: [
        { level: 1, itemCount: 3, cost: 100 },
        { level: 2, itemCount: 2, cost: 240 },
      ],
    })
    // 报价单上存的明细带着层级、父行、累计数量与引用的子 BOM
    const items = (record.items || []) as unknown as Array<Record<string, unknown>>
    expect(items.map((item) => [item.lineNo, item.level, item.parentLine, Number(item.totalQty), item.subBom])).toEqual([
      [1, 1, null, 10, null],
      [2, 1, null, 5, null],
      [3, 1, null, 3, null],
      [4, 1, null, 2, sub.bomFileId],
      [5, 2, 4, 20, null],
      [6, 2, 4, 10, null],
    ])
  })

  it('档位按累计数量选：顶层用 20 个子装配时，子 BOM 里的行按 200 个、100 个取价；差异的合计只与第一层的行核对', async () => {
    await payload.update({ collection: 'bom-rows', id: asmRowId, data: { qty: 20 }, overrideAccess: true })
    await repriceQuotation(payload, { id: quotationId, user: engineer })

    // 200 个过了 100 个的档：10 元 → 8 元。子装配的单位成本从 120 降到 100
    expect(await itemsOfRevision(quotationId, 2)).toEqual([
      [1, 1, null, 10, null, 'priced', 10, 11.5, 100, 115],
      [2, 1, null, 5, null, 'no_price', null, null, null, null],
      [3, 1, null, 3, null, 'no_price', null, null, null, null],
      [4, 1, null, 20, sub.bomFileId, 'priced', 100, 115, 2000, 2300],
      [5, 2, 4, 200, null, 'priced', 8, 9.2, 1600, 1840],
      [6, 2, 4, 100, null, 'priced', 4, 4.6, 400, 460],
    ])
    const result = await compare(quotationId)
    expect([result.from?.revisionNo, result.to?.revisionNo]).toEqual([1, 2])
    // 快照里的数量是累计数量：子 BOM 里第 6 行的单价、成本没变，累计数量与金额变了
    expect(result.diff?.rows.map((row) => [row.lineNo, row.kind, row.changes, row.amountDelta])).toEqual([
      [1, 'unchanged', [], 0],
      [2, 'unchanged', [], 0],
      [3, 'unchanged', [], 0],
      [4, 'changed', ['qty', 'cost', 'price', 'amount'], 202400],
      [5, 'changed', ['qty', 'cost', 'price', 'amount'], 161000],
      [6, 'changed', ['qty', 'amount'], 41400],
    ])
    // 逐行之和只加第一层（子装配那一行的金额已经是它展开出来的各行之和），与小计的差相等
    expect(result.diff?.summary).toMatchObject({
      unchanged: 3,
      changed: 3,
      qtyChanged: 3,
      priceChanged: 2,
      costChanged: 2,
      materialCost: { before: 340, after: 2100, delta: 176000 },
      subtotal: { before: 391, after: 2415, delta: 202400 },
      rowSum: 202400,
      balanced: true,
    })
  })

  it('导出：客户版只列第一层；内部版列出各层，子 BOM 里的行用层级序号，引用子 BOM 的那一行写着是哪一份', async () => {
    const say = translatorFor('zh')
    const exportExcel = async (audience: 'customer' | 'internal') => {
      const exported = await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience }))
      track.stored.push(exported.storedFileId)
      const storedFile = await payload.findByID({ collection: 'stored-files', id: exported.storedFileId, depth: 0, overrideAccess: true })
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(await getObjectBuffer(storedFile.bucket, storedFile.storageKey))
      // 明细表：表头那一行的第一格是「序号」，下面到第一格空出来为止是明细。
      // 内部版在单价之后多了加工费与可制造性调整各两列，明细宽到 20 列（备注是最后一列）
      const sheet = workbook.getWorksheet(say(audience === 'internal' ? 'qx.sheet.internal' : 'qx.sheet.quote')) as ExcelJS.Worksheet
      const rows = (sheet.getRows(1, sheet.rowCount) ?? []).map((row) => Array.from({ length: 20 }, (_unused, column) => row.getCell(column + 1).value))
      const headerAt = rows.findIndex((cells) => cells[0] === say('qd.col.line'))
      expect(headerAt, '找不到明细的表头').toBeGreaterThan(0)
      const lines: unknown[][] = []
      for (const cells of rows.slice(headerAt + 1)) {
        if (cells[0] === null || cells[0] === undefined || cells[0] === '') break
        lines.push(cells)
      }
      return lines
    }

    // 客户版（没有成本一列）：子装配是单独的一行，它展开出来的行不给客户看。
    // 明细在单价之后多了一列加工费单价（价格的组成部分）：第 13 列（cells[13]）是它，行金额移到 cells[14]
    const customer = await exportExcel('customer')
    expect(customer.map((cells) => [cells[0], cells[1], cells[7], cells[12], cells[13], cells[14]])).toEqual([
      [1, 'R101', 10, 11.5, '', 115],
      [2, 'R102', 5, '', '', ''],
      [3, 'R103', 3, '', '', ''],
      [4, 'U1', 20, 115, '', 2300],
    ])
    // 内部版：各层都列出来，子 BOM 里的行是 4.1、4.2；第 4 行的备注里写着子 BOM 的版本标识。
    // 内部版在单价之后多了加工费与可制造性调整各两列：单位成本仍在 cells[12]、单价在 cells[13]、行金额移到 cells[18]，备注在 cells[19]
    const internal = await exportExcel('internal')
    expect(internal.map((cells) => [cells[0], cells[1], cells[7], cells[12], cells[13], cells[18]])).toEqual([
      [1, 'R101', 10, 10, 11.5, 115],
      [2, 'R102', 5, '', '', ''],
      [3, 'R103', 3, '', '', ''],
      [4, 'U1', 20, 100, 115, 2300],
      ['4.1', 'R101', 10, 8, 9.2, 1840],
      ['4.2', 'R102', 5, 4, 4.6, 460],
    ])
    expect(internal[3][19]).toBe(`子 BOM：${subLabel()}`)
    expect(internal[4][19]).toBe('')
  })

  it('同一份子 BOM 用在两处：两处的行各算各的，配对的键带着上面各行；子 BOM 里的一行不进报价之后两处都少一行', async () => {
    const second = await row(root.bomFileId, root.customerId, 6, { qty: 1, refdes: 'U2', description: '备用电源板组件', subBom: sub.bomFileId })
    await repriceQuotation(payload, { id: quotationId, user: engineer })
    expect(await itemsOfRevision(quotationId, 3)).toEqual([
      [1, 1, null, 10, null, 'priced', 10, 11.5, 100, 115],
      [2, 1, null, 5, null, 'no_price', null, null, null, null],
      [3, 1, null, 3, null, 'no_price', null, null, null, null],
      [4, 1, null, 20, sub.bomFileId, 'priced', 100, 115, 2000, 2300],
      [5, 2, 4, 200, null, 'priced', 8, 9.2, 1600, 1840],
      [6, 2, 4, 100, null, 'priced', 4, 4.6, 400, 460],
      // 第二处只用 1 个：子 BOM 的行按 10 个、5 个取价，没有过档
      [7, 1, null, 1, sub.bomFileId, 'priced', 120, 138, 120, 138],
      [8, 2, 7, 10, null, 'priced', 10, 11.5, 100, 115],
      [9, 2, 7, 5, null, 'priced', 4, 4.6, 20, 23],
    ])
    expect((await compare(quotationId, { from: 2, to: 3 })).diff?.summary).toMatchObject({ added: 3, changed: 0, balanced: true })

    // 子 BOM 里原先缺价的那一行不进报价了：两处各少一行，两处的子装配都便宜了
    await decideRows(payload, { bomFileId: sub.bomFileId, user: engineer, action: 'ignore_row', rowIds: [sub.rowIds.unpriced] })
    await repriceQuotation(payload, { id: quotationId, user: engineer })
    const result = await compare(quotationId, { from: 3, to: 4 })
    expect(result.diff?.rows.filter((row) => row.kind === 'removed').map((row) => [row.key, row.amountDelta])).toEqual([
      [`${asmRowId}/${sub.rowIds.unpriced}`, -46000],
      [`${second}/${sub.rowIds.unpriced}`, -2300],
    ])
    expect(result.diff?.rows.find((row) => row.key === asmRowId)?.changes).toEqual(['cost', 'price', 'amount'])
    expect(result.diff?.rows.find((row) => row.key === second)?.changes).toEqual(['cost', 'price', 'amount'])
    expect(result.diff?.summary).toMatchObject({ unchanged: 5, changed: 2, removed: 2, added: 0, subtotal: { before: 2553, after: 2070, delta: -48300 }, rowSum: -48300, balanced: true })
  })

  it('子 BOM 还不能报价时的原因：还没有完成匹配；别的客户的、成环的、层数超限的（保存时拦下的几种，这里是第二道）', async () => {
    await payload.update({ collection: 'bom-files', id: sub.bomFileId, data: { parseStatus: 'matching' }, overrideAccess: true })
    try {
      await expect(computeQuotation(payload, root.bomFileId)).rejects.toMatchObject({ ...statusError(422), message: `子 BOM「${subLabel()}」还没有完成匹配，不能报价。` })
      await expect(repriceQuotation(payload, { id: quotationId, user: engineer })).rejects.toMatchObject({ ...statusError(422), message: `子 BOM「${subLabel()}」还没有完成匹配，不能报价。` })
    } finally {
      await payload.update({ collection: 'bom-files', id: sub.bomFileId, data: { parseStatus: 'completed' }, overrideAccess: true })
    }
    // 报价没有因此多出一次计价
    expect((await loadQuotationCompare(payload, { id: quotationId, user: engineer })).to?.revisionNo).toBe(4)

    // foreign 的第 20 行引用 c1，c1 → … → c9：连同 foreign 一共 10 层。层数超限：c9 再引用 c10 就到了第 11 层
    await linkSql(chainRows[9], chain[10])
    await expect(computeQuotation(payload, foreign.bomFileId)).rejects.toMatchObject({ ...statusError(422), message: '子 BOM 的层级超过 10 层，不能报价。' })
    await linkSql(chainRows[9], null)
    // 成环：c9 反过来引用 foreign
    await linkSql(chainRows[9], foreign.bomFileId)
    await expect(computeQuotation(payload, foreign.bomFileId)).rejects.toMatchObject({ ...statusError(422), message: `子 BOM 的引用形成了循环（${marker}-foreign-v1），不能报价。` })
    await linkSql(chainRows[9], null)
    // 别的客户的子 BOM
    await linkSql(foreignRowId, sub.bomFileId)
    await expect(computeQuotation(payload, foreign.bomFileId)).rejects.toMatchObject({ ...statusError(422), message: `子 BOM「${subLabel()}」不属于这个客户，不能报价。` })
    await linkSql(foreignRowId, chain[1])
    // 改回去之后能算：展开到第 10 层，用到 9 份子 BOM，共 13 行（foreign 的 3 行、引用 c1 的那一行、c1 到 c9 各一行）；链上那些行没有物料
    const computed = await computeQuotation(payload, foreign.bomFileId)
    expect(computed.built.summary).toMatchObject({ levelCount: 10, subBomCount: 9, itemCount: 13, noPriceCount: 3, unmatchedCount: 0 })
    // 按层级的成本只列不是子装配的行（各层加起来就是材料成本）：第 2 到 9 层各只有一行，都是引用下一份的子装配，
    // 所以只列得出第 1 层（foreign 自己的 3 行）与第 10 层（c9 的那一行，没有物料，成本是 0）
    expect(computed.built.summary.costByLevel).toEqual([
      { level: 1, itemCount: 3, cost: 100, pct: 100 },
      { level: 10, itemCount: 1, cost: 0, pct: 0 },
    ])
  })

  it('被引用作子 BOM 的 BOM 不能删除；它来自的那次导入也不能回滚，原因里写着引用的行数', async () => {
    const spare = await lightBom(root.customerId, 'spare')
    const job = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'bom_import', sourceHash: `${marker}-spare`, status: 'completed', retryCount: 0, rollbackable: true, stagingStats: { customerId: root.customerId }, finalStats: { bomFile: spare } },
      overrideAccess: true,
    })
    jobs.push(String(job.id))
    expect(await assessRollback(payload, job)).toEqual({ ok: true, target: { kind: 'bom', bomFileId: spare, rows: 0 } })

    const holder = await row(root.bomFileId, root.customerId, 7, { subBom: spare })
    const holderInSub = await row(sub.bomFileId, root.customerId, 6, { subBom: spare })
    expect(await assessRollback(payload, job)).toEqual({ ok: false, reason: 'hasSubBomReferences', count: 2 })
    expect(rollbackBlockMessage({ reason: 'hasSubBomReferences', count: 2 })).toBe('这次导入生成的 BOM 已经被 2 行引用作子 BOM，不能回滚：回滚会把这些行上的引用一并清掉。')
    // 数量是 1 时英文用单数
    expect(rollbackBlockMessage({ reason: 'hasSubBomReferences', count: 1 }, 'en')).toBe(
      'The BOM created by this import is already referenced as a sub-BOM by 1 row and cannot be rolled back: a rollback would clear that reference.',
    )
    expect(rollbackBlockMessage({ reason: 'hasSubBomReferences', count: 3 }, 'en')).toBe(
      'The BOM created by this import is already referenced as a sub-BOM by 3 rows and cannot be rolled back: a rollback would clear those references.',
    )

    // 删除前的守卫：这份 BOM 自己一行都没有，拦下它的是别的 BOM 的行对它的引用
    await expect(payload.delete({ collection: 'bom-files', id: spare, overrideAccess: true })).rejects.toMatchObject({ ...statusError(422), message: expect.stringContaining('引用它作子 BOM 的行') })
    await payload.update({ collection: 'bom-rows', id: holder, data: { subBom: null }, overrideAccess: true })
    await expect(payload.delete({ collection: 'bom-files', id: spare, overrideAccess: true })).rejects.toMatchObject(statusError(422))
    await payload.update({ collection: 'bom-rows', id: holderInSub, data: { subBom: null }, overrideAccess: true })
    expect(await assessRollback(payload, job)).toEqual({ ok: true, target: { kind: 'bom', bomFileId: spare, rows: 0 } })
    await payload.delete({ collection: 'bom-files', id: spare, overrideAccess: true })
    await payload.delete({ collection: 'bom-rows', id: holder, overrideAccess: true })
    await payload.delete({ collection: 'bom-rows', id: holderInSub, overrideAccess: true })
  })

  it('合并与拆分：行上的引用跟着复制过去；合并时被引用的那一份也是来源之一的话不带走', async () => {
    // root 的第 8 行引用另一份轻量 BOM（合并时它不是来源之一）
    const extra = await lightBom(root.customerId, 'extra')
    await row(root.bomFileId, root.customerId, 8, { refdes: 'X8', subBom: extra })
    const countOf = async (bomFileId: string) => (await payload.count({ collection: 'bom-rows', where: { bomFile: { equals: bomFileId } }, overrideAccess: true })).totalDocs

    // 拆分：只把子装配那一行拆出去，引用跟着走
    const split = await splitBomFile(payload, { sourceBomId: root.bomFileId, rowIds: [asmRowId], versionLabel: `${marker}-split`, runMatching: false, user: engineer })
    const splitRows = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: split.bomFileId } }, depth: 0, overrideAccess: true })
    expect(splitRows.docs.map((entry) => [entry.refdes, entry.subBom ?? null])).toEqual([['U1', sub.bomFileId]])

    // 合并 root 与它引用的 sub：sub 的行原样复制进来，子装配那一行不再引用它（再引用就重复算了）；引用别的 BOM 的那一行照旧带着引用
    const expected = (await countOf(root.bomFileId)) + (await countOf(sub.bomFileId))
    const merged = await mergeBomFiles(payload, { sourceBomIds: [root.bomFileId, sub.bomFileId], versionLabel: `${marker}-merged`, runMatching: false, user: engineer })
    expect(merged.rowCount).toBe(expected)
    const mergedRows = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: merged.bomFileId } }, sort: 'rowNo', depth: 0, overrideAccess: true })
    expect(mergedRows.docs.map((entry) => [entry.refdes, entry.subBom ?? null]).filter(([refdes]) => refdes === 'U1' || refdes === 'X8')).toEqual([
      ['U1', null],
      ['X8', extra],
    ])

    // 用例建出来的两份：先删它们自己的来源数组，再按「先删行、再删 BOM」删掉
    const created = [merged.bomFileId, split.bomFileId]
    track.bomFiles.push(...created)
    await getDbPool().query('DELETE FROM bom_files_rels WHERE parent_id = ANY($1::uuid[])', [created])
    for (const bomFileId of created) await deleteBomFile(payload, { bomFileId })
  })
})
