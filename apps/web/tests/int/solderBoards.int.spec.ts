// @vitest-environment node
import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'node:path'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { canSeeBoard, createBoard, deleteBoard, getBoardDetail, getProgressRefs, setProgressRefs, SOLDER_MAX_FILE_BYTES, type UploadFileInput } from '@/modules/solder'
import { POST as postBoards } from '@/app/api/solder/boards/route'
import { PublicError } from '@/lib/utils/errors'
import { getDbPool } from '@/lib/db/pool'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { appLogin } from '../helpers/appLogin'

// 上传路由经 next/headers 读请求头；直接调处理函数时把当前这一次请求的头交进去（见 bomSamples.int.spec.ts）
const scope = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => scope.headers }))

type Account = User & { collection: 'users' }

// 焊接板（清单第 194 节）：建板（贴装坐标 + BOM）、权限矩阵、进度按人隔离、删除的归属判断。
// 需要真实数据库（test:int 在迁移之后跑；这里只是写出来不在这台机器上执行——子智能体的环境不连数据库）。
// 权限点：「BOM焊接：查看」（solder.read）看列表 / 板子 / 视图数据与进度，「BOM焊接：上传与删除」（solder.upload）
// 上传与删除；能看到哪些板与对比记录同一条口径（范围全部 / 按客户 / 自己建立的）
describe('焊接板：建板、权限与进度（清单第 194 节）', () => {
  let payload: Payload
  const marker = `int-solder-${Date.now().toString(36)}`
  const roleIds: string[] = []
  const userIds: string[] = []
  const boardIds: string[] = []
  const storedFileIds: string[] = []
  let customerId = ''
  let dir = ''
  const accounts = {} as Record<'uploader' | 'viewer' | 'outsider', Account>
  let uploaderCookie = ''

  // 上传路由的会话：把这一次请求的头（带登录 Cookie）交进请求作用域，再把带着同一份头的请求对象传给处理函数
  const postFor = (form: FormData) => {
    scope.headers = new Headers({ cookie: uploaderCookie, 'sec-fetch-site': 'same-origin' })
    return postBoards(new Request('http://localhost:3000/api/solder/boards', { method: 'POST', headers: scope.headers, body: form }))
  }

  // 最小的贴装坐标（CSV，毫米）：两只电阻 + BOM 表
  const placementsCsv = (offset: number) => `Designator,Mid X,Mid Y,Layer,Rotation,Comment\nR1,${10 + offset},0,Top,0,10k\nC1,${20 + offset},5,Bottom,90,100n\n`
  const bomCsv = 'Designator,Value,Footprint,Comment\nR1,10k,R0603,贴片电阻\nC1,100n,C0402,贴片电容\n'
  // 最小的板框 DXF（照 fixtures/outline-example.dxf 的组码格式裁剪：一个闭合的 LWPOLYLINE 矩形）
  const outlineDxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'BOARD_OUTLINE', '90', '4', '70', '1',
    '10', '0.0', '20', '0.0', '10', '40.0', '20', '0.0', '10', '40.0', '20', '30.0', '10', '0.0', '20', '30.0',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')
  const file = (name: string, text: string): UploadFileInput => ({ buffer: Buffer.from(text, 'utf8'), fileName: name, mimeType: 'text/plain' })

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-solder-'))
    const role = async (suffix: string, permissions: Array<'solder.read' | 'solder.upload' | 'bom.read'>, dataScope: 'all' | 'customers' = 'customers') => {
      const created = await payload.create({
        collection: 'roles',
        data: { name: `焊接板 ${suffix} ${marker}`, code: `sd-${suffix}-${Date.now().toString(36)}`, permissions, dataScope, isSystem: false, status: 'active' },
        overrideAccess: true,
      })
      roleIds.push(String(created.id))
      return String(created.id)
    }
    const uploadRole = await role('up', ['solder.read', 'solder.upload'])
    const readRole = await role('read', ['solder.read'])
    // 只有上传、没有查看的账号：一块板也看不到（上传前置了查看权限的场景照权限矩阵判）
    const outRole = await role('out', ['solder.upload'])
    customerId = String((await payload.create({ collection: 'customers', data: { name: `${marker}-cust`, code: `${marker}-c`, status: 'active' }, overrideAccess: true })).id)

    const makeAccount = async (key: 'uploader' | 'viewer' | 'outsider', id: string) => {
      const created = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, username: `${marker}-${key}`, password: 'Solder@123456', role: id, status: 'active', _verified: true, accessibleCustomers: [customerId] },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      accounts[key] = { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
    }
    await makeAccount('uploader', uploadRole)
    await makeAccount('viewer', readRole)
    await makeAccount('outsider', outRole)
    const { token } = await appLogin(payload, { email: accounts.uploader.email, password: 'Solder@123456' })
    uploaderCookie = `payload-token=${token}`
  })

  afterAll(async () => {
    const pool = getDbPool()
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    // 板子按记录的 ID 删；它名下的进度随 deleteBoard 一起删，这里兜一层；文件库记录与对象按登记的 ID 删
    for (const boardId of boardIds) {
      await pool.query('DELETE FROM solder_progress WHERE board_id = $1', [boardId]).catch(() => undefined)
      await pool.query('DELETE FROM solder_boards WHERE id = $1', [boardId]).catch(() => undefined)
    }
    for (const fileId of storedFileIds) {
      await pool.query('DELETE FROM stored_files WHERE id = $1', [fileId]).catch(() => undefined)
    }
    for (const userId of userIds) await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => undefined)
    for (const roleId of roleIds) await pool.query('DELETE FROM roles WHERE id = $1', [roleId]).catch(() => undefined)
    if (customerId) await pool.query('DELETE FROM customers WHERE id = $1', [customerId]).catch(() => undefined)
  })

  it('上传（贴装坐标 + BOM）建板：统计、板框与左表行都来自解析结果，原始文件与 pcbdata 进存储', async () => {
    const { id } = await createBoard(payload, {
      user: accounts.uploader,
      title: `${marker} 板`,
      customerId,
      placementFiles: [file('pnp.txt', placementsCsv(0))],
      bomFile: file('bom.csv', bomCsv),
    })
    boardIds.push(id)
    expect(id).toBeTruthy()
    const detail = await getBoardDetail(payload, { user: accounts.uploader, boardId: id })
    expect(detail.rows.length).toBeGreaterThan(0)
    expect(detail.refs).toEqual(['R1', 'C1'])
    expect(detail.doneRefs).toEqual([])
    // pcbdata 不进详情：行里只有值 / 封装 / 位号 / 下标
    expect(JSON.stringify(detail.rows)).not.toContain('edges_bbox')
  })

  it('解析失败给读得懂的原因：认不出的贴装文件按解析侧的原文回 422', async () => {
    await expect(
      createBoard(payload, { user: accounts.uploader, placementFiles: [file('not-a-board.txt', '随便写点什么，没有表头\n')] }),
    ).rejects.toThrow(/贴片坐标表头/)
  })

  it('同一组文件的重复上传不再建新板：409 点名已有的板子（按内容哈希，与文件名无关）', async () => {
    // 与第一块板同一内容的贴装坐标与 BOM，换文件名再传：内容哈希相同，不再翻倍
    await expect(
      createBoard(payload, {
        user: accounts.uploader,
        title: `${marker} 重复板`,
        customerId,
        placementFiles: [file('another-name.txt', placementsCsv(0))],
        bomFile: file('another-name.csv', bomCsv),
      }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining(`已经有一块内容相同的焊接板「${marker} 板」`) })
    // 内容改了任何一字（坐标不同）就算新板：查重按哈希集合完全相同判
    const changed = await createBoard(payload, {
      user: accounts.uploader,
      title: `${marker} 改了内容的板`,
      customerId,
      placementFiles: [file('pnp.txt', placementsCsv(9))],
      bomFile: file('bom.csv', bomCsv),
    })
    boardIds.push(changed.id)
  })

  it('同一组文件多传一份板框不算重复；查重只看自己名下的板子', async () => {
    // 已有板子的文件哈希集合里没有板框：多带一份板框的照常建板
    const withOutline = await createBoard(payload, {
      user: accounts.uploader,
      title: `${marker} 带板框的板`,
      customerId,
      placementFiles: [file('pnp.txt', placementsCsv(0))],
      bomFile: file('bom.csv', bomCsv),
      outlineFile: file('outline.dxf', outlineDxf),
    })
    boardIds.push(withOutline.id)
    // 别的账号传同一组内容不算重复：查重只在自己名下的板子里找（看不看得到别人的板子是数据范围的事，不能凭上传去探）
    const byOutsider = await createBoard(payload, {
      user: accounts.outsider,
      title: `${marker} 外人的板`,
      placementFiles: [file('pnp.txt', placementsCsv(0))],
      bomFile: file('bom.csv', bomCsv),
    })
    boardIds.push(byOutsider.id)
  })

  it('只传了表头的 BOM 按没有 BOM 处理：不逐个位号报「BOM 里没有」，来源记贴装坐标', async () => {
    // 有位号列、没有数据行的 BOM：解析出零行，不再让全部位号各自报「BOM 里没有」
    const headersOnly = await createBoard(payload, {
      user: accounts.uploader,
      title: `${marker} 表头 BOM 的板`,
      customerId,
      placementFiles: [file('pnp.txt', placementsCsv(3))],
      bomFile: file('headers-only.csv', 'Designator,Value,Footprint,Comment\n'),
    })
    boardIds.push(headersOnly.id)
    const detail = await getBoardDetail(payload, { user: accounts.uploader, boardId: headersOnly.id })
    expect(detail.source).toBe('pick-place')
    expect(detail.warnings.some((warning) => warning.includes('BOM 表里没有读到数据行'))).toBe(true)
    expect(detail.warnings.some((warning) => warning.includes('BOM 里没有'))).toBe(false)
    // 对照：真的有数据行的 BOM 来源仍是「贴装坐标 + BOM 表」（第一块板）
    expect((await getBoardDetail(payload, { user: accounts.uploader, boardId: boardIds[0] })).source).toBe('pick-place+bom')
  })

  it('权限矩阵：没有「BOM焊接：上传与删除」的账号建不了板；没有「查看」的看不到', async () => {
    // 上传权限不足：403（服务里的 deniedMessage）
    await expect(createBoard(payload, { user: accounts.viewer, placementFiles: [file('pnp.txt', placementsCsv(1))] })).rejects.toMatchObject({ status: 403 })
    // 建好的板子：有查看权限、客户范围内的人看得到；只有上传权限（没有查看）的账号连详情的权限门都过不了
    const boardId = boardIds[0]
    expect(canSeeBoard(accounts.viewer, { customer: customerId, createdBy: String(accounts.uploader.id) })).toBe(true)
    expect(canSeeBoard(accounts.outsider, { customer: customerId, createdBy: String(accounts.uploader.id) })).toBe(false)
    await expect(getBoardDetail(payload, { user: accounts.outsider, boardId })).rejects.toMatchObject({ status: 403 })
  })

  it('进度按人隔离：每个人的 done 是自己的；回传里不认识的位号被丢掉', async () => {
    const boardId = boardIds[0]
    const detail = await getBoardDetail(payload, { user: accounts.uploader, boardId })
    const known = new Set(detail.refs)
    await setProgressRefs(payload, { user: accounts.uploader, boardId, done: ['R1', 'X99'], knownRefs: known })
    expect(await getProgressRefs(payload, { user: accounts.uploader, boardId })).toEqual(['R1'])
    // 另一个有查看权限的人：同一块板、自己的进度是空的
    expect(await getProgressRefs(payload, { user: accounts.viewer, boardId })).toEqual([])
    await setProgressRefs(payload, { user: accounts.viewer, boardId, done: ['C1'], knownRefs: known })
    expect(await getProgressRefs(payload, { user: accounts.viewer, boardId })).toEqual(['C1'])
    expect(await getProgressRefs(payload, { user: accounts.uploader, boardId })).toEqual(['R1'])
  })

  it('删除的归属判断：只能删自己建立的板子（范围「全部」的例外）；删除连带进度', async () => {
    const boardId = boardIds[0]
    // outsider 有上传权限但板子不是他的：403
    await expect(deleteBoard(payload, { user: accounts.outsider, boardId })).rejects.toMatchObject({ status: 403 })
    // 建立人自己删：板子与他名下的进度一起没
    await deleteBoard(payload, { user: accounts.uploader, boardId })
    const pool = getDbPool()
    const left = await pool.query('SELECT COUNT(*)::int AS n FROM solder_progress WHERE board_id = $1', [boardId])
    expect(left.rows[0].n).toBe(0)
    boardIds.splice(boardIds.indexOf(boardId), 1)
  })

  it('没有客户归属的板子只有建立人自己看得到（范围「全部」的例外）', async () => {
    const { id } = await createBoard(payload, { user: accounts.uploader, placementFiles: [file('pnp.txt', placementsCsv(2))] })
    boardIds.push(id)
    expect(canSeeBoard(accounts.uploader, { createdBy: String(accounts.uploader.id) })).toBe(true)
    // viewer 的范围是「按客户」，这块板没有客户归属：看不得
    expect(canSeeBoard(accounts.viewer, { createdBy: String(accounts.uploader.id) })).toBe(false)
    await expect(getBoardDetail(payload, { user: accounts.viewer, boardId: id })).rejects.toBeInstanceOf(PublicError)
  })

  it('路由把守：超过单文件大小上限回 413，文案的 MB 数与 limits 的常量一致', async () => {
    const form = new FormData()
    form.set('placements', new File([Buffer.alloc(SOLDER_MAX_FILE_BYTES + 1)], 'big.txt', { type: 'text/plain' }))
    const response = await postFor(form)
    expect(response.status).toBe(413)
    expect(((await response.json()) as { message?: string }).message).toBe('文件超过大小限制（10 MB）：big.txt。')
  })

  it('路由把守：空文件回 422', async () => {
    const form = new FormData()
    form.set('placements', new File([], 'empty.txt', { type: 'text/plain' }))
    const response = await postFor(form)
    expect(response.status).toBe(422)
    expect(((await response.json()) as { message?: string }).message).toBe('上传文件为空。')
  })

  it('建立过焊接板的账号删不掉（原因点名焊接板）；只有进度的账号删得掉，进度随账号一起删', async () => {
    // 板子的建立人不允许为空：删账号会被数据库挡下，账号的删除钩子先拦，回读得懂的原因（正确做法是停用账号）
    const pool = getDbPool()
    const role = await payload.create({
      collection: 'roles',
      data: { name: `焊接板 del ${marker}`, code: `sd-del-${Date.now().toString(36)}`, permissions: ['solder.read', 'solder.upload'], dataScope: 'customers', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    roleIds.push(String(role.id))
    const make = async (key: string) => {
      const user = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, username: `${marker}-${key}`, password: 'Solder@123456', role: role.id, status: 'active', _verified: true, accessibleCustomers: [customerId] },
        overrideAccess: true,
      })
      userIds.push(String(user.id))
      return { ...(await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
    }
    const owner = await make('owner')
    const helper = await make('helper')
    const board = await createBoard(payload, { user: owner, customerId, placementFiles: [file('del.txt', placementsCsv(4))] })
    boardIds.push(board.id)
    const detail = await getBoardDetail(payload, { user: helper, boardId: board.id })
    await setProgressRefs(payload, { user: helper, boardId: board.id, done: ['R1'], knownRefs: new Set(detail.refs) })
    await expect(payload.delete({ collection: 'users', id: owner.id, overrideAccess: true })).rejects.toMatchObject({ status: 422, message: expect.stringContaining('焊接板') })
    expect(await payload.findByID({ collection: 'users', id: owner.id, depth: 0, overrideAccess: true })).toBeTruthy()
    // 只有进度、没有板的账号：删得掉，他名下的进度跟着没了（板子与别人的进度不受影响）
    await payload.delete({ collection: 'users', id: helper.id, overrideAccess: true })
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM solder_progress WHERE user_id = $1', [helper.id])).rows[0].n).toBe(0)
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM solder_boards WHERE id = $1', [board.id])).rows[0].n).toBe(1)
    // 板子删掉之后，建立人就能删了
    await deleteBoard(payload, { user: owner, boardId: board.id })
    await payload.delete({ collection: 'users', id: owner.id, overrideAccess: true })
    boardIds.splice(boardIds.indexOf(board.id), 1)
    for (const id of [owner.id, helper.id]) userIds.splice(userIds.indexOf(String(id)), 1)
  })
})
