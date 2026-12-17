// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import config from '@/payload.config'
import { deniedMessage } from '@/lib/access/policy'
import type { DataScope, Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import { loadBomDetail, searchBomSubBomOptions, setRowSubBom, SUB_BOM_SEARCH_LIMIT } from '@/modules/bom'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import type { User } from '@/payload-types'

// 「子 BOM」一栏的搜索（清单第 172 节，真实数据库）：设置引用用的两个下拉按关键字在这份 BOM 的全部行、同一个客户的全部 BOM 里找；
// 权限点与设置引用相同、范围外的与不存在的一样是 404；纯数字的关键字把行号正好是它的排在最前；按字面找；上限与匹配的总数；
// 详情页「原始行」的筛选用的是同一个转义。夹具的前三份 BOM 与「成本与报价」那份用例相同（见 helpers/seedQuotableBom），
// 其余的行与轻量 BOM 是这里加的，全部按 ID 清理

type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'
const MISSING_ID = '00000000-0000-4000-8000-000000000000'
const sorted = (ids: string[]) => [...ids].sort()

describe('子 BOM 一栏的搜索', () => {
  let payload: Payload
  const marker = `sbs-${Date.now().toString(36)}`
  const track: QuotableTrack = emptyQuotableTrack()
  let engineer: Account
  // root 里加了许多行；sub 与 root 是同一个客户，foreign 是另一个客户的
  let root: QuotableSeed
  let sub: QuotableSeed
  let foreign: QuotableSeed
  let counter = 0
  // 这次加的行：按用途取 ID
  const rows: Record<string, string> = {}
  // 这次加的轻量 BOM
  const boms: Record<string, string> = {}

  const subLabel = () => `${marker}-sub-v1`

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  // 自定义角色 + 账号：角色只有给定的权限点与数据范围
  const account = async (permissions: Permission[], dataScope: DataScope = 'all', accessibleCustomers: string[] = []) => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `子 BOM 搜索用例 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope, isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: { email: `sbs-${marker}-${counter}@autobom.test`, password: PASSWORD, role: role.id, status: 'active', _verified: true, accessibleCustomers },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }

  const row = async (bomFileId: string, customerId: string, rowNo: number, data: Record<string, unknown> = {}) => {
    const created = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFileId, customer: customerId, rowNo, rawData: { rowNo, 数量: 1 }, qty: 1, currentStatus: 'confirmed', ...data },
      overrideAccess: true,
    })
    track.rows.push(String(created.id))
    return String(created.id)
  }

  // 一份一行都没有的轻量 BOM
  const lightBom = async (customerId: string, suffix: string, extra: Record<string, unknown> = {}) => {
    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-${suffix}.xlsx`, originalFilename: `${marker}-${suffix}.xlsx`, size: 128, sha256: `${marker}-${suffix}`, storageKey: `int/${marker}-${suffix}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    track.stored.push(String(stored.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: String(stored.id), customer: customerId, versionLabel: `${marker}-${suffix}`, hash: `${marker}-${suffix}`, parseStatus: 'completed', ...extra },
      overrideAccess: true,
    })
    track.bomFiles.push(String(bomFile.id))
    return String(bomFile.id)
  }

  const search = (kind: 'rows' | 'targets', keyword: string, user: Account | null = engineer, bomFileId = root.bomFileId) =>
    searchBomSubBomOptions(payload, { bomFileId, kind, keyword, user })
  const rowIds = async (keyword: string, user: Account | null = engineer, bomFileId = root.bomFileId) => {
    const found = await search('rows', keyword, user, bomFileId)
    if (found.kind !== 'rows') throw new Error('应当回行')
    return found.rows.map((entry) => entry.id)
  }
  const targetIds = async (keyword: string, user: Account | null = engineer, bomFileId = root.bomFileId) => {
    const found = await search('targets', keyword, user, bomFileId)
    if (found.kind !== 'targets') throw new Error('应当回子 BOM')
    return found.options.map((option) => option.id)
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const user = await payload.create({
      collection: 'users',
      data: { email: `sbs-${marker}-engineer@autobom.test`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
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

    const { bomFileId, customerId } = root
    // 文字里带「50」、行号却很小的一行：纯数字的关键字找出来时，它不能排到行号正好是 50 的那两行前面
    rows.early = await row(bomFileId, customerId, 7, { description: 'rated 50V' })
    rows.hit = await row(bomFileId, customerId, 50, { refdes: 'ZZ-SEARCH-1', customerPartNumber: 'CPN-ZZ-1', description: 'Special search part' })
    // 多工作表：同一个行号在另一个工作表里还有一行
    rows.sheetHit = await row(bomFileId, customerId, 50, { refdes: 'ZZ-SEARCH-2', normalizedData: { sourceSheet: 'Sheet2' } })
    rows.maker = await row(bomFileId, customerId, 51, { manufacturerPN: 'MPN-UNIQUE-42' })
    rows.upper = await row(bomFileId, customerId, 52, { refdes: 'QAZ' })
    rows.lower = await row(bomFileId, customerId, 53, { refdes: 'qaz' })
    rows.percent = await row(bomFileId, customerId, 54, { description: 'tolerance 50%' })
    rows.plain = await row(bomFileId, customerId, 55, { description: 'tolerance 50 ohm' })
    rows.underscore = await row(bomFileId, customerId, 56, { customerPartNumber: 'A_B' })
    rows.noUnderscore = await row(bomFileId, customerId, 57, { customerPartNumber: 'AXB' })
    rows.backslash = await row(bomFileId, customerId, 58, { description: 'C:\\dir' })
    rows.eaten = await row(bomFileId, customerId, 59, { description: 'C:dir' })
    rows.long = await row(bomFileId, customerId, 60, { description: `L${'x'.repeat(100)}G` })
    for (let index = 0; index < 60; index += 1) rows[`fill${200 + index}`] = await row(bomFileId, customerId, 200 + index, { refdes: `FILL-${200 + index}` })
    // 同一个关键字在别的 BOM 里也有：找行只在这一份里找
    rows.decoy = await row(sub.bomFileId, customerId, 90, { refdes: 'ZZ-SEARCH-9' })

    // 先建的那份排在后（按最近上传在前）；两次新建之间隔几毫秒，建出的时间不会相同
    boms.power = await lightBom(customerId, 'power-v2', { projectName: `${marker} 电源板` })
    await new Promise((resolve) => setTimeout(resolve, 5))
    boms.io = await lightBom(customerId, 'io-v3')
    boms.foreignPower = await lightBom(foreign.customerId, 'power-foreign')
  }, 180_000)

  afterAll(async () => {
    await cleanupQuotableBom(getDbPool(), track)
  })

  it('权限与范围：没登录、没有权限点、范围外的 BOM 都拒绝，找行与找子 BOM 一样', async () => {
    const viewer = await account(['bom.read'])
    // 只看得见另一个客户：读 BOM 要「BOM：读取」、找要「数据：维护」，两个权限点都给，范围只给 foreign 那一个客户
    const scoped = await account(['bom.read', 'data.maintain'], 'customers', [foreign.customerId])
    const input = { bomFileId: root.bomFileId, keyword: 'ZZ' } as const

    await expect(searchBomSubBomOptions(payload, { ...input, kind: 'rows', user: null })).rejects.toMatchObject({ status: 401, message: '请先登录。' })
    await expect(searchBomSubBomOptions(payload, { ...input, kind: 'targets', user: null })).rejects.toMatchObject({ status: 401, message: '请先登录。' })
    await expect(searchBomSubBomOptions(payload, { ...input, kind: 'rows', user: viewer })).rejects.toMatchObject({ status: 403, message: expect.stringContaining(deniedMessage('data.maintain')) })
    await expect(searchBomSubBomOptions(payload, { ...input, kind: 'targets', user: viewer })).rejects.toMatchObject({ status: 403 })
    // 范围外的 BOM 与不存在的一样是 404，两种都一样
    await expect(searchBomSubBomOptions(payload, { ...input, kind: 'rows', user: scoped })).rejects.toMatchObject({ status: 404 })
    await expect(searchBomSubBomOptions(payload, { ...input, kind: 'targets', user: scoped })).rejects.toMatchObject({ status: 404 })
    await expect(searchBomSubBomOptions(payload, { ...input, kind: 'rows', bomFileId: MISSING_ID, user: engineer })).rejects.toMatchObject({ status: 404, message: 'BOM 不存在。' })
    await expect(searchBomSubBomOptions(payload, { ...input, kind: 'targets', bomFileId: MISSING_ID, user: engineer })).rejects.toMatchObject({ status: 404 })

    // 范围内的账号在自己的 BOM 里找得到；只列当前账号读得到的子 BOM——范围限定在另一个客户的账号，找不到 root 这边名字匹配的那一份
    expect(await rowIds('ZZ-SEARCH-1', scoped, foreign.bomFileId)).toEqual([])
    expect(await targetIds(`${marker}-power`, scoped, foreign.bomFileId)).toEqual([boms.foreignPower])
  }, 60_000)

  it('行：位号、客户料号、制造商料号、描述都找得到，不区分大小写，只在这份 BOM 的行里找；已经引用了的标出来，多工作表的带着工作表名', async () => {
    // 位号：两行（其中一行在另一个工作表里）；sub 里同名的诱饵不在
    expect(sorted(await rowIds('zz-search'))).toEqual(sorted([rows.hit, rows.sheetHit]))
    expect(await rowIds('CPN-zz')).toEqual([rows.hit])
    expect(await rowIds('mpn-unique')).toEqual([rows.maker])
    expect(await rowIds('special')).toEqual([rows.hit])
    // 不区分大小写
    expect(sorted(await rowIds('QAZ'))).toEqual(sorted([rows.upper, rows.lower]))

    const found = await search('rows', 'zz-search')
    expect(found).toMatchObject({ kind: 'rows', keyword: 'zz-search', limit: SUB_BOM_SEARCH_LIMIT, matched: 2 })
    if (found.kind !== 'rows') throw new Error('应当回行')
    expect(found.rows.find((entry) => entry.id === rows.hit)).toMatchObject({
      rowNo: 50,
      sheet: '',
      customerPartNumber: 'CPN-ZZ-1',
      refdes: 'ZZ-SEARCH-1',
      description: 'Special search part',
      subBom: null,
    })
    expect(found.rows.find((entry) => entry.id === rows.sheetHit)).toMatchObject({ rowNo: 50, sheet: 'Sheet2', refdes: 'ZZ-SEARCH-2', subBom: null })

    // 这一行引用了 sub 之后：找出来的选项上带着那一份的名字，换个关键字找也带着
    expect(await setRowSubBom(payload, { bomFileId: root.bomFileId, rowId: rows.hit, subBomId: sub.bomFileId, user: engineer })).toMatchObject({ changed: true })
    expect(await rowIds('CPN-ZZ')).toEqual([rows.hit])
    const byPart = await search('rows', 'CPN-ZZ')
    if (byPart.kind !== 'rows') throw new Error('应当回行')
    expect(byPart.rows[0]?.subBom).toEqual({ id: sub.bomFileId, versionLabel: subLabel() })
    const byRefdes = await search('rows', 'zz-search')
    if (byRefdes.kind !== 'rows') throw new Error('应当回行')
    expect(sorted(byRefdes.rows.map((entry) => entry.subBom?.id ?? 'none'))).toEqual(sorted([sub.bomFileId, 'none']))

    // 描述太长：只带回前 60 个字符
    const long = await search('rows', `L${'x'.repeat(100)}`)
    if (long.kind !== 'rows') throw new Error('应当回行')
    expect(long.rows.map((entry) => [entry.id, entry.description])).toEqual([[rows.long, `L${'x'.repeat(59)}`]])
  }, 60_000)

  it('纯数字的关键字：行号正好是它的那几行排在最前，其余按行号；匹配的总数与列出来的一样多', async () => {
    const found = await search('rows', '50')
    if (found.kind !== 'rows') throw new Error('应当回行')
    // 第 50 行有两行（另一个工作表里还有一行），都在最前
    expect(sorted(found.rows.slice(0, 2).map((entry) => entry.id))).toEqual(sorted([rows.hit, rows.sheetHit]))
    // 后面是文字里带 50 的行，按行号：第 7 行（耐压 50V）、容差那一行、「50 ohm」那一行、行号 250 的填充行（位号 FILL-250）
    const rest = found.rows.slice(2).map((entry) => entry.id)
    expect(rest).toEqual(expect.arrayContaining([rows.early, rows.percent, rows.plain, rows.fill250]))
    expect(rest).not.toContain(rows.hit)
    expect(rest).not.toContain(rows.sheetHit)
    expect(found.matched).toBe(found.rows.length)
  }, 60_000)

  it('按字面找：% 与 _ 不是通配符，反斜杠不吞掉后面的字符；超长关键字截到 120 个字符，两头的空白去掉', async () => {
    expect(await rowIds('50%')).toEqual([rows.percent])
    expect(await rowIds('A_B')).toEqual([rows.underscore])
    expect(await rowIds('C:\\dir')).toEqual([rows.backslash])
    // 对照：这三行去掉关键字里的符号之后才找得到——不转义的话它们会被一起找出来
    expect(await rowIds('AXB')).toEqual([rows.noUnderscore])
    expect(await rowIds('C:dir')).toEqual([rows.eaten])

    expect(await search('rows', '  CPN-ZZ  ')).toMatchObject({ keyword: 'CPN-ZZ', matched: 1 })
    // 「FILL」后面跟着 200 个字符：截到 120 个字符之后与哪一行都对不上
    expect(await search('rows', `FILL${'y'.repeat(200)}`)).toMatchObject({ keyword: `FILL${'y'.repeat(116)}`, matched: 0, rows: [] })
  }, 60_000)

  it('上限：只回 50 条，匹配的总数一起回；关键字为空时按行号列前 50 条', async () => {
    const fill = await search('rows', 'FILL')
    if (fill.kind !== 'rows') throw new Error('应当回行')
    expect(fill).toMatchObject({ limit: SUB_BOM_SEARCH_LIMIT, matched: 60 })
    expect(fill.rows).toHaveLength(SUB_BOM_SEARCH_LIMIT)
    expect(fill.rows.map((entry) => entry.rowNo)).toEqual(Array.from({ length: SUB_BOM_SEARCH_LIMIT }, (_value, index) => 200 + index))

    const every = await search('rows', '')
    if (every.kind !== 'rows') throw new Error('应当回行')
    expect(every.rows).toHaveLength(SUB_BOM_SEARCH_LIMIT)
    expect(every.rows[0]?.rowNo).toBe(1)
    expect(every.matched).toBe(track.rows.length - 9)
  }, 60_000)

  it('子 BOM：只在同一个客户的 BOM 里找、不含自己，按版本标识与项目名找，最近上传的在前', async () => {
    // 版本标识：另一个客户那份的名字里也带着同样的词，不在
    expect(await targetIds(`${marker}-power`)).toEqual([boms.power])
    expect(await targetIds('-sub-v1')).toEqual([sub.bomFileId])
    // 项目名
    expect(await targetIds('电源板')).toEqual([boms.power])
    // 什么都不输：这个客户除 root 以外的都在，最近上传的在前
    const every = await search('targets', '')
    expect(every).toMatchObject({ kind: 'targets', limit: SUB_BOM_SEARCH_LIMIT, matched: 3 })
    if (every.kind !== 'targets') throw new Error('应当回子 BOM')
    expect(every.options.map((option) => option.id)).toEqual([boms.io, boms.power, sub.bomFileId])
    expect(every.options.find((option) => option.id === boms.power)?.projectName).toBe(`${marker} 电源板`)
    expect(await search('targets', 'no-such-label')).toMatchObject({ matched: 0, options: [] })
  }, 60_000)

  it('详情页「原始行」的筛选按字面找，与找行是同一个转义；很长的数字串只按文字找、不报错', async () => {
    const rowsOf = async (q: string) => (await loadBomDetail(root.bomFileId, engineer, { q, limit: 200 })).rows.map((entry) => entry.id)
    expect(await rowsOf('50%')).toEqual([rows.percent])
    expect(await rowsOf('A_B')).toEqual([rows.underscore])
    expect(await rowsOf('C:\\dir')).toEqual([rows.backslash])
    // 不带符号的写法只找得到不带符号的那一行
    expect(await rowsOf('AXB')).toEqual([rows.noUnderscore])
    expect(await rowsOf('C:dir')).toEqual([rows.eaten])
    // 纯数字：行号正好是它的那一行也找得到（它的文字里没有这两个数字）；结果按行号排。把行号正好是它的排在最前是下拉找行的规则，详情页没有——
    // 行号比它小、文字里又碰巧带这两个数字的行照样排在前面（种子行的制造商料号里带着标记，标记碰巧含「57」时就是这样）
    const byNumber = await loadBomDetail(root.bomFileId, engineer, { q: '57', limit: 200 })
    const numbers = byNumber.rows.map((entry) => entry.rowNo)
    expect(numbers).toEqual([...numbers].sort((left, right) => left - right))
    expect(numbers).toContain(57)
    // 第 257 行（位号 FILL-257）是按文字找到的，排在按行号找到的第 57 行后面
    const ids = byNumber.rows.map((entry) => entry.id)
    expect(ids.indexOf(rows.noUnderscore)).toBeGreaterThan(-1)
    expect(ids.indexOf(rows.noUnderscore)).toBeLessThan(ids.indexOf(rows.fill257))
    // 20 位的数字串超出整数列能放的范围：只按文字找，找不到就是找不到
    expect(await rowsOf('99999999999999999999')).toEqual([])
  }, 60_000)
})
