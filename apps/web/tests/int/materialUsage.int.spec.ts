// @vitest-environment node
import { randomBytes, randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { POST as syncUsageRoute } from '@/app/api/admin/materials/usage/sync/route'
import { GET as getBomReuseRoute } from '@/app/api/bom/[id]/reuse/route'
import { GET as getMaterialUsageRoute } from '@/app/api/materials/[id]/usage/route'
import { GET as getUsageStatsRoute } from '@/app/api/materials/usage-stats/route'
import { GET as getV1MaterialUsage } from '@/app/api/v1/materials/[id]/usage/route'
import type { Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { runInTransaction } from '@/lib/payload/transaction'
import { createApiKey } from '@/modules/platform'
import {
  applyUsageMock,
  isMockReusedMaterial,
  loadBomReuseSummary,
  loadMaterialUsageProjects,
  loadMaterialUsageStats,
  loadMaterialUsageSummary,
  loadReuseCountsOfMaterials,
  listMaterialUsageEvents,
  listMaterialIdsByReuse,
  memoryWatermarkStore,
  removeUsagesOfBomRow,
  syncMaterialUsages,
} from '@/modules/materials'
import config from '@/payload.config'
import { appLogin } from '../helpers/appLogin'
import { acquireGlobalScanLock, releaseGlobalScanLock } from '../helpers/globalScanLock'
import { roleId } from '../helpers/roles'

// 物料复用统计整条链路（清单第 196 节，需求 R3）：复核结论 → 定时同步推导现状与日志 → 统计接口与开放接口。
// 同步的全库扫描（第一轮回填）照 helpers/globalScanLock.ts 的隔离做法：整个文件持全局扫描锁，与别的全库扫描用例排队。
// 自建客户（编号 DEMO- 前缀，mock 的圈定范围）、账号、物料、BOM 与复核结论（结论只追加，直接写集合并回写行状态），收尾按 ID 删。
// 客户、项目与人名都是虚构的示例风格名称
const PASSWORD = 'Usage@123456'
const ORIGIN = 'http://localhost:3000'

type Session = { cookie: string }

// 配了对外地址（PAYLOAD_SERVER_URL）之后，带 Cookie 的请求只有来自可信来源才被认作已登录：Origin 在白名单里，
// 或者带 Sec-Fetch-Site（same-origin / same-site）。持续集成与本机模拟都配了这个地址，所以直接调路由处理函数时要补上，
// 否则带会话 Cookie 的请求一律 401（没配地址的本地开发里不补也是通的，问题只在配了地址的环境里出现）
const sessionHeaders = (session: Session): Record<string, string> => ({ cookie: session.cookie, 'sec-fetch-site': 'same-origin' })

const sqlRows = async <T>(text: string, values: unknown[] = []): Promise<T[]> => {
  const client = await getDbPool().connect()
  try {
    const result = await client.query(text, values)
    return result.rows as T[]
  } finally {
    client.release()
  }
}

describe('物料复用统计：同步、撤销、幂等、回填、mock 与接口', () => {
  const marker = `mu-${randomBytes(4).toString('hex')}`
  const created = {
    users: [] as string[],
    roles: [] as string[],
    customers: [] as string[],
    materials: [] as string[],
    bomFiles: [] as string[],
    bomRows: [] as string[],
    reviews: [] as string[],
    runs: [] as string[],
    ruleVersions: [] as string[],
    storedFiles: [] as string[],
    apiKeys: [] as string[],
  }
  let payload: Payload
  let admin: Session
  let auditor: Session
  let scoped: Session
  let ownOnly: Session
  let adminActor: Actor & { id: string }
  let scopedActor: Actor & { id: string }
  let ownOnlyActor: Actor & { id: string }
  let customerId = ''
  let otherCustomerId = ''
  let materialA = ''
  let materialB = ''
  let bomFileId = ''
  let rowA = ''
  let rowB = ''

  const currentUsages = async (): Promise<Array<{ bom_row_id: string; material_id: string }>> =>
    sqlRows(`SELECT bom_row_id, material_id FROM material_usages WHERE bom_row_id = ANY($1)`, [[rowA, rowB]])

  const eventsOf = async (materialId: string): Promise<Array<{ kind: string; source: string; sync_batch: string | null }>> =>
    sqlRows(
      `SELECT kind::text AS kind, source::text AS source, sync_batch FROM material_usage_events WHERE material_id = $1 ORDER BY created_at`,
      [materialId],
    )

  beforeAll(async () => {
    await acquireGlobalScanLock()
    payload = await getPayload({ config })
    resetMemoryRateLimits()

    // 主客户带 DEMO- 前缀（mock 只对这个前缀圈范围）；另一个客户给「别的项目」造历史用
    const customer = await payload.create({ collection: 'customers', data: { name: `示例客户甲 ${marker}`, code: `DEMO-MU-${marker.toUpperCase()}` } as never, overrideAccess: true })
    customerId = String(customer.id)
    created.customers.push(customerId)
    const other = await payload.create({ collection: 'customers', data: { name: `示例客户乙 ${marker}`, code: `MU-OTHER-${marker.toUpperCase()}` } as never, overrideAccess: true })
    otherCustomerId = String(other.id)
    created.customers.push(otherCustomerId)

    // 账号：管理员触发同步与签密钥；审计员没有「数据维护」权限点（有读取权限），用来核对 403。
    // 另有两个范围账号：scoped 只看得见主客户（数据范围按客户收窄），ownOnly 是 own 范围（对使用数据判为拒绝）
    for (const [slug, roleCode] of [
      ['admin', 'admin'],
      ['auditor', 'auditor'],
    ] as const) {
      const email = `${marker}-${slug}@autobom.local`
      const user = await payload.create({
        collection: 'users',
        data: { email, username: `${marker}-${slug}`, password: PASSWORD, role: await roleId(payload, roleCode), status: 'active', _verified: true } as never,
        overrideAccess: true,
      })
      created.users.push(String(user.id))
      const { token } = await appLogin(payload, { email, password: PASSWORD })
      if (slug === 'admin') {
        admin = { cookie: `payload-token=${token}` }
        adminActor = (await payload.findByID({ collection: 'users', id: String(user.id), depth: 1, overrideAccess: true })) as unknown as Actor & { id: string }
      } else {
        auditor = { cookie: `payload-token=${token}` }
      }
    }

    // 客户范围账号要用的角色：都有「物料：查看」（物料主数据全局可读），数据范围一个按客户、一个只看自己
    const scopedRole = await payload.create({
      collection: 'roles',
      data: { name: `${marker}-scoped`, code: `mu_${marker.slice(3)}_scoped`, permissions: ['materials.read'], dataScope: 'customers', isSystem: false, status: 'active' } as never,
      overrideAccess: true,
    })
    created.roles.push(String(scopedRole.id))
    const ownRole = await payload.create({
      collection: 'roles',
      data: { name: `${marker}-own`, code: `mu_${marker.slice(3)}_own`, permissions: ['materials.read'], dataScope: 'own', isSystem: false, status: 'active' } as never,
      overrideAccess: true,
    })
    created.roles.push(String(ownRole.id))
    for (const [slug, role, accessibleCustomers] of [
      ['scoped', scopedRole, () => [customerId]],
      ['ownonly', ownRole, () => []],
    ] as const) {
      const email = `${marker}-${slug}@autobom.local`
      const user = await payload.create({
        collection: 'users',
        data: { email, username: `${marker}-${slug}`, password: PASSWORD, role: role.id, status: 'active', _verified: true, accessibleCustomers: accessibleCustomers() } as never,
        overrideAccess: true,
      })
      created.users.push(String(user.id))
      const { token } = await appLogin(payload, { email, password: PASSWORD })
      if (slug === 'scoped') {
        scoped = { cookie: `payload-token=${token}` }
        scopedActor = (await payload.findByID({ collection: 'users', id: String(user.id), depth: 1, overrideAccess: true })) as unknown as Actor & { id: string }
      } else {
        ownOnly = { cookie: `payload-token=${token}` }
        ownOnlyActor = (await payload.findByID({ collection: 'users', id: String(user.id), depth: 1, overrideAccess: true })) as unknown as Actor & { id: string }
      }
    }

    // 物料两颗
    const material = await payload.create({ collection: 'materials', data: { materialCode: `MU-A-${marker}`, normalizedName: '示例电容 100nF' }, overrideAccess: true })
    materialA = String(material.id)
    created.materials.push(materialA)
    const material2 = await payload.create({ collection: 'materials', data: { materialCode: `MU-B-${marker}`, normalizedName: '示例电阻 10K' }, overrideAccess: true })
    materialB = String(material2.id)
    created.materials.push(materialB)

    // BOM：一份文件两行（file 走文件库登记）
    const placeholder = await ensureStoredFileRecord(payload, {
      storageKey: `material-usage/${marker}/placeholder.xlsx`,
      filename: 'placeholder.xlsx',
      originalFilename: 'placeholder.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 16,
      sha256: randomUUID(),
      bucket: 'autobom',
      sourceType: 'bom',
    })
    created.storedFiles.push(String(placeholder.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: placeholder.id, customer: customerId, versionLabel: `${marker}-V1`, hash: `hash-${marker}`, parseStatus: 'completed', rowCount: 2, projectName: '示例项目一' },
      overrideAccess: true,
    })
    bomFileId = String(bomFile.id)
    created.bomFiles.push(bomFileId)

    // 匹配运行必须挂在规则版本上：草稿版本不会被运行采样
    const version = await payload.create({ collection: 'rule-versions', data: { versionCode: `MU-${marker}`, status: 'draft', hash: `hash-${marker}` } as never, overrideAccess: true })
    created.ruleVersions.push(String(version.id))
    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bomFileId, customer: customerId, ruleVersion: version.id, status: 'completed' },
      overrideAccess: true,
    })
    created.runs.push(String(run.id))

    const makeRow = async (rowNo: number, refdes: string, qty: number) => {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFileId, customer: customerId, rowNo, rawData: { refdes, qty }, refdes, qty, currentStatus: 'confirmed' },
        overrideAccess: true,
      })
      created.bomRows.push(String(row.id))
      return String(row.id)
    }
    rowA = await makeRow(1, 'C1,C2,C3,C4', 4)
    rowB = await makeRow(2, 'R1,R2', 2)
    // 第三行还停在未处理：没有结论、没有使用现状。复用率的分母只数已确认物料的行，这一行不该被数进去
    await makeRow(3, 'D1', 1)
  })

  afterAll(async () => {
    // 结论只追加，这里整段清理自建的数据：先删使用数据（现状与日志）与结论，再删行，最后删上游记录
    await sqlRows(`DELETE FROM material_usage_events WHERE material_id = ANY($1)`, [created.materials]).catch(() => undefined)
    await sqlRows(`DELETE FROM material_usages WHERE material_id = ANY($1)`, [created.materials]).catch(() => undefined)
    for (const id of created.reviews) await payload.delete({ collection: 'bom-row-reviews', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.bomRows) await payload.delete({ collection: 'bom-rows', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.runs) await payload.delete({ collection: 'matching-runs', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.bomFiles) await payload.delete({ collection: 'bom-files', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.materials) await payload.delete({ collection: 'materials', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.ruleVersions) await payload.delete({ collection: 'rule-versions', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.apiKeys) await payload.delete({ collection: 'api-keys', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.users) await payload.delete({ collection: 'users', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.roles) await payload.delete({ collection: 'roles', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.storedFiles) await payload.delete({ collection: 'stored-files', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    for (const id of created.customers) await payload.delete({ collection: 'customers', id, overrideAccess: true, overrideLock: true }).catch(() => undefined)
    releaseGlobalScanLock()
  })

  // 直接写一条复核结论（复核模块的写路径要匹配锁与审批，这里只造同步要看的「当前结论」），行状态一并回写
  const review = async (rowId: string, action: string, materialId: string | null, batchId: string) => {
    const record = await payload.create({
      collection: 'bom-row-reviews',
      data: {
        bomRow: rowId,
        matchingRun: created.runs[0]!,
        customer: customerId,
        selectedMaterial: materialId,
        action,
        reviewedBy: created.users[0]!,
        reviewedAt: new Date().toISOString(),
        batchId,
      } as never,
      overrideAccess: true,
    })
    created.reviews.push(String(record.id))
    return record
  }

  const sync = async () => syncMaterialUsages(payload, { store: memoryWatermarkStore(), now: new Date() })

  it('第一次运行等于回填：确认一行 → material-usages 多一条、日志多一条 add（source backfill）', async () => {
    await review(rowA, 'manual_bind', materialA, `${marker}-b1`)
    const store = memoryWatermarkStore()
    const summary = await syncMaterialUsages(payload, { store, now: new Date() })
    expect(summary.mode).toBe('backfill')
    expect(summary.added).toBeGreaterThanOrEqual(1)
    expect((await currentUsages())).toContainEqual({ bom_row_id: rowA, material_id: materialA })
    expect((await eventsOf(materialA)).some((event) => event.kind === 'add' && event.source === 'backfill')).toBe(true)
    // 水位推进了
    expect(await store.get()).not.toBeNull()
  })

  it('同一轮幂等：水位之后没有新的结论时，再跑一遍不增不删', async () => {
    const before = await currentUsages()
    const eventsBefore = await sqlRows<{ count: string }>(`SELECT count(*) AS count FROM material_usage_events WHERE material_id = ANY($1)`, [[materialA, materialB]])
    // 水位取 0 之后的时刻、窗口上界取 60 秒前：早前写的结论落进窗口，但比对之后什么都不做。
    // added / removed 是全库计数，并行跑的其它用例可能在这个窗口里写过结论，这里不断言它们；
    // 幂等看的是自建物料与行：现状一条不动、日志一条不增（断言收窄到自建的数据）
    const summary = await syncMaterialUsages(payload, { store: memoryWatermarkStore(new Date(0).toISOString()), now: new Date(Date.now() - 60_000) })
    expect(summary.mode).toBe('sync')
    expect(await currentUsages()).toEqual(before)
    const eventsAfter = await sqlRows<{ count: string }>(`SELECT count(*) AS count FROM material_usage_events WHERE material_id = ANY($1)`, [[materialA, materialB]])
    expect(Number(eventsAfter[0]!.count)).toBe(Number(eventsBefore[0]!.count))
  })

  it('撤销（重新打开）之后这一行不再算用过：现状删掉、日志多一条 remove', async () => {
    await review(rowA, 'reopen', null, `${marker}-b2`)
    const summary = await sync()
    expect(summary.removed).toBeGreaterThanOrEqual(1)
    expect((await currentUsages())).not.toContainEqual({ bom_row_id: rowA, material_id: materialA })
    expect((await eventsOf(materialA)).some((event) => event.kind === 'remove' && event.source === 'backfill')).toBe(true)
  })

  it('行上换绑了料：删旧建新，add 与 remove 各一条', async () => {
    await review(rowA, 'manual_bind', materialB, `${marker}-b3`)
    await sync()
    const usages = await currentUsages()
    expect(usages).toContainEqual({ bom_row_id: rowA, material_id: materialB })
    expect(usages).not.toContainEqual({ bom_row_id: rowA, material_id: materialA })
    const removeEvents = (await eventsOf(materialA)).filter((event) => event.kind === 'remove')
    expect(removeEvents.length).toBeGreaterThanOrEqual(1)
  })

  it('行删除的清理兜底：现状跟着清掉并记一条 cleanup 的 remove', async () => {
    expect((await currentUsages()).some((usage) => usage.bom_row_id === rowA)).toBe(true)
    const removed = await removeUsagesOfBomRow(payload, rowA)
    expect(removed).toBe(1)
    expect((await currentUsages()).some((usage) => usage.bom_row_id === rowA)).toBe(false)
    expect((await eventsOf(materialB)).some((event) => event.kind === 'remove' && event.sync_batch === 'cleanup:row-delete')).toBe(true)
    // 把现状建回去（最后一次确认的料），给后面的统计与接口用例当数据
    await sqlRows(
      `INSERT INTO material_usages (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
       VALUES ($1, $2, $3, $4, '示例项目一', 4, 4, now() - interval '30 days', now(), 'sync') ON CONFLICT (material_id, bom_row_id) DO NOTHING`,
      [materialB, bomFileId, rowA, customerId],
    )
  })

  it('mock 可重复运行：入选的物料每一行现状造一条，已有的不重复写', async () => {
    // 此时 DEMO 客户名下的现状只有 rowA 这一行（rowB 还没确认）。mock 只按客户的 DEMO- 前缀圈范围：库里别的演示客户
    // （演示数据、上一遍没收干净的用例）名下也可能有现状，所以全库的条数只断言「不少于这一行」，精确的条数数 materialB 自己的。
    // materialB 入不入选由它的 ID 经散列决定：期望值用同一个函数算，不写死
    const expected = isMockReusedMaterial(materialB) ? 1 : 0
    const first = await applyUsageMock(payload, { now: new Date() })
    expect(first.drafted).toBeGreaterThanOrEqual(expected)
    expect(first.inserted).toBeGreaterThanOrEqual(expected)
    const mockEvents = (await eventsOf(materialB)).filter((event) => event.source === 'mock')
    expect(mockEvents).toHaveLength(expected)
    if (expected === 1) expect(mockEvents[0]!.kind).toBe('add')
    // 再跑一遍：按 (material, bomFile, bomRow, source) 去重，已有的不重复写
    const second = await applyUsageMock(payload, { now: new Date() })
    expect(second.drafted).toBe(first.drafted)
    expect(second.inserted).toBe(0)
    expect((await eventsOf(materialB)).filter((event) => event.source === 'mock')).toHaveLength(expected)
  })

  it('mock 重跑时撤掉不再造的记录（现状已经不在的那一行），别的来源的日志不动', async () => {
    // rowB 还没有确认、没有现状：给它直接写一条 mock 记录（相当于「原先造过、后来这一行现状没了」），重跑之后应该被撤掉；
    // rowA 的 mock 记录（materialB 入选时才有）与别的来源的日志都照旧
    await sqlRows(
      `INSERT INTO material_usage_events (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, kind, source, occurred_at, sync_batch)
       VALUES ($1, $2, $3, $4, '示例-旧项目', 1, 'add', 'mock', now() - interval '3 days', 'mock')`,
      [materialB, bomFileId, rowB, customerId],
    )
    const mine = async () =>
      sqlRows<{ bom_row_id: string | null; source: string }>(
        `SELECT bom_row_id, source::text AS source FROM material_usage_events WHERE material_id = $1`,
        [materialB],
      )
    const before = await mine()
    expect(before.filter((event) => event.source === 'mock' && event.bom_row_id === rowB)).toHaveLength(1)
    const expectedOthers = before.filter((event) => event.source !== 'mock').length
    const expectedRowA = before.filter((event) => event.source === 'mock' && event.bom_row_id === rowA).length
    const result = await applyUsageMock(payload, { now: new Date() })
    expect(result.removed).toBeGreaterThanOrEqual(1)
    const after = await mine()
    expect(after.filter((event) => event.source === 'mock' && event.bom_row_id === rowB)).toHaveLength(0)
    expect(after.filter((event) => event.source === 'mock' && event.bom_row_id === rowA)).toHaveLength(expectedRowA)
    expect(after.filter((event) => event.source !== 'mock')).toHaveLength(expectedOthers)
    // 撤掉的只是 source = mock 的那一行：按主键删，别的行没有被带走
    expect(after).toHaveLength(before.length - 1)
  })

  it('物料被使用现状引用时拒绝删除（删除守卫）', async () => {
    // rowA 的现状还在（清理兜底那条用例建回去的）：删除物料要被 requireNoDependents 拦下，并给出可读的原因
    await expect(payload.delete({ collection: 'materials', id: materialB, overrideAccess: true, overrideLock: true })).rejects.toThrow(/物料使用记录/)
  })

  it('复用率：分子只数「首次导入之前别的项目已经用过」的物料，分母是已确认物料的行数', async () => {
    // 给 materialB 造一条更早的、别的客户与项目（示例项目零）的 add 历史
    await sqlRows(
      `INSERT INTO material_usage_events (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, kind, source, occurred_at, sync_batch)
       VALUES ($1, $2, NULL, $3, '示例项目零', 2, 'add', 'sync', now() - interval '60 days', 'seed')`,
      [materialB, bomFileId, otherCustomerId],
    )
    // rowB 确认 materialA：materialA 没有更早的使用历史，不计入分子
    await review(rowB, 'manual_bind', materialA, `${marker}-b4`)
    await sync()
    const summary = await loadBomReuseSummary(payload, bomFileId)
    expect(summary.confirmedRows).toBe(2)
    expect(summary.reusedRows).toBe(1)
    expect(summary.reuseRate).toBe(50)
  })

  it('汇总、项目列表与统计：复用次数、项目去重、只数一次的物料', async () => {
    const summary = await loadMaterialUsageSummary(payload, materialB, adminActor)
    expect(summary.bomCount).toBe(1)
    expect(summary.projectCount).toBeGreaterThanOrEqual(1)
    expect(summary.firstUsedAt).toBeTruthy()
    expect(summary.lastUsedAt).toBeTruthy()

    const projects = await loadMaterialUsageProjects(payload, materialB, { page: 1, limit: 10 }, adminActor)
    expect(projects.total).toBeGreaterThanOrEqual(1)
    const group = projects.projects.find((project) => project.projectName === '示例项目一')
    expect(group).toBeDefined()
    expect(group!.customerName).toContain('示例客户甲')
    expect(group!.bomCount).toBe(1)
    expect(group!.boms.some((bom) => bom.id === bomFileId)).toBe(true)

    const stats = await loadMaterialUsageStats(payload, { limit: 20 }, adminActor)
    const top = stats.top.find((item) => item.materialId === materialB)
    expect(top).toBeDefined()
    expect(top!.reuseCount).toBe(1)
    expect(stats.customers.some((item) => item.customerId === customerId && item.confirmedRows >= 2 && item.reusedRows >= 1)).toBe(true)

    // 客户筛选：只在这个客户的范围里数
    const scoped = await loadMaterialUsageStats(payload, { customerId, limit: 20 }, adminActor)
    expect(scoped.customers.every((item) => item.customerId === customerId)).toBe(true)

    // 列表页的「复用次数」列：给当前页的物料各补一个数
    const counts = await loadReuseCountsOfMaterials(payload, [materialA, materialB], adminActor)
    expect(counts.get(materialB)).toBe(1)
    expect(counts.get(materialA)).toBe(1)

    const events = await listMaterialUsageEvents(payload, materialB, { page: 1, limit: 5 }, adminActor)
    expect(events.totalDocs).toBeGreaterThanOrEqual(2)
    expect(events.items[0]!.occurredAt).toBeTruthy()
  })

  it('列表页按复用次数排序：关键字与各项筛选在真实数据库上查得到，复用多的在前、同数按编码', async () => {
    // 这条查询只在「按复用次数排序」时走到；单元用例用的是假数据库（只核参数编号），列名与筛选要在这里对着真实的表核
    // 给两只料补上筛选用的字段（类别、制造商、封装、生命周期各一个本用例专属的写法）
    const tag = `MU-${marker}`
    await payload.update({ collection: 'materials', id: materialA, data: { category: `电容-${tag}`, manufacturer: `示例厂商甲-${tag}`, manufacturerPN: `PN-A-${tag}`, defaultPackage: '0402', lifecycleStatus: 'trial' }, overrideAccess: true })
    await payload.update({ collection: 'materials', id: materialB, data: { category: `电阻-${tag}`, manufacturer: `示例厂商乙-${tag}`, manufacturerPN: `PN-B-${tag}`, defaultPackage: '0603', lifecycleStatus: 'active' }, overrideAccess: true })

    // 关键字：编码、名称、原厂料号、制造商四列都搜
    expect((await listMaterialIdsByReuse(payload, { q: `MU-A-${marker}` }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialA])
    expect((await listMaterialIdsByReuse(payload, { q: `PN-B-${tag}` }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialB])
    expect((await listMaterialIdsByReuse(payload, { q: `示例厂商甲-${tag}` }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialA])
    // 四项筛选各自生效，组合起来只剩一只
    expect((await listMaterialIdsByReuse(payload, { category: `电阻-${tag}` }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialB])
    expect((await listMaterialIdsByReuse(payload, { pkg: '0603', q: tag }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialB])
    expect((await listMaterialIdsByReuse(payload, { lifecycle: 'trial', q: tag }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialA])
    expect((await listMaterialIdsByReuse(payload, { manufacturer: `示例厂商乙-${tag}`, q: tag }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialB])
    expect((await listMaterialIdsByReuse(payload, { q: tag, category: `电容-${tag}`, lifecycle: 'active' }, { page: 1, limit: 20 }, adminActor)).totalDocs).toBe(0)

    // 排序：三只料的编码都带本用例的标记，按标记搜；两只老料现在各被一份 BOM 用过（同数，按编码排）。
    // 另造第三只料、两份别的 BOM 里各用过一次（复用次数 2），它排到最前。不往 bomFileId 上挂：后面几条用例按它数复用率
    expect((await listMaterialIdsByReuse(payload, { q: marker }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialA, materialB])
    const materialMost = await payload.create({ collection: 'materials', data: { materialCode: `MU-C-${marker}`, normalizedName: '示例电感 10uH' }, overrideAccess: true })
    const materialMostId = String(materialMost.id)
    created.materials.push(materialMostId)
    const makeFileWithRow = async (label: string, customer: string) => {
      const file = await payload.create({
        collection: 'bom-files',
        data: { file: created.storedFiles[0], customer, versionLabel: `${marker}-${label}`, hash: `hash-${label}-${marker}`, parseStatus: 'completed', rowCount: 2, projectName: '示例项目二' },
        overrideAccess: true,
      })
      created.bomFiles.push(String(file.id))
      const first = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: file.id, customer, rowNo: 1, rawData: { refdes: 'L1', qty: 1 }, refdes: 'L1', qty: 1, currentStatus: 'confirmed' },
        overrideAccess: true,
      })
      created.bomRows.push(String(first.id))
      const second = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: file.id, customer, rowNo: 2, rawData: { refdes: 'L2', qty: 1 }, refdes: 'L2', qty: 1, currentStatus: 'confirmed' },
        overrideAccess: true,
      })
      created.bomRows.push(String(second.id))
      return { fileId: String(file.id), firstRowId: String(first.id), secondRowId: String(second.id) }
    }
    const insertUsage = (material: string, file: string, row: string, customer: string) =>
      sqlRows(
        `INSERT INTO material_usages (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
         VALUES ($1, $2, $3, $4, '示例项目二', 1, 1, now() - interval '5 days', now(), 'sync') ON CONFLICT (material_id, bom_row_id) DO NOTHING`,
        [material, file, row, customer],
      )
    const mostFile = await makeFileWithRow('V2', customerId)
    await insertUsage(materialMostId, mostFile.fileId, mostFile.firstRowId, customerId)
    // 同一份 BOM 只算一次：同一份文件里再用一行，复用次数还是 1——另建一份文件才算 2
    await insertUsage(materialMostId, mostFile.fileId, mostFile.secondRowId, customerId)
    expect((await listMaterialIdsByReuse(payload, { q: marker }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialA, materialB, materialMostId])
    const mostOtherFile = await makeFileWithRow('V3', otherCustomerId)
    await insertUsage(materialMostId, mostOtherFile.fileId, mostOtherFile.firstRowId, otherCustomerId)
    // 复用多的在前，其余按编码；分页（每页一条：第二页是 materialA，第三页是 materialB）
    expect((await listMaterialIdsByReuse(payload, { q: marker }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialMostId, materialA, materialB])
    expect((await listMaterialIdsByReuse(payload, { q: marker }, { page: 2, limit: 1 }, adminActor)).ids).toEqual([materialA])
    expect((await listMaterialIdsByReuse(payload, { q: marker }, { page: 3, limit: 1 }, adminActor)).ids).toEqual([materialB])
    // 客户范围受限的账号只数自己客户名下的：第三只料在示例客户乙名下的那次不计，三只同数、按编码排
    expect((await listMaterialIdsByReuse(payload, { q: marker }, { page: 1, limit: 20 }, scopedActor)).ids).toEqual([materialA, materialB, materialMostId])
    // own 范围对使用数据判为拒绝：列得出物料，复用次数一律按 0（按编码排）
    expect((await listMaterialIdsByReuse(payload, { q: marker }, { page: 1, limit: 20 }, ownOnlyActor)).ids).toEqual([materialA, materialB, materialMostId])
    // 按名称搜；封装与关键字组合时搜不到没填封装的第三只料
    expect((await listMaterialIdsByReuse(payload, { q: '示例电感' }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([materialMostId])
    expect((await listMaterialIdsByReuse(payload, { q: '示例电感', pkg: '0402' }, { page: 1, limit: 20 }, adminActor)).ids).toEqual([])
  })

  it('客户范围受限的账号：使用数据只看得到自己客户名下的（与集合 read 策略同一个判定）', async () => {
    // 管理员（全局范围）看得到别的客户（示例客户乙）的历史日志；受限账号看不到，条数也少
    const adminEvents = await listMaterialUsageEvents(payload, materialB, { page: 1, limit: 50 }, adminActor)
    expect(adminEvents.items.some((item) => item.customerName.includes('示例客户乙'))).toBe(true)
    const scopedEvents = await listMaterialUsageEvents(payload, materialB, { page: 1, limit: 50 }, scopedActor)
    expect(scopedEvents.totalDocs).toBeLessThan(adminEvents.totalDocs)
    expect(scopedEvents.items.every((item) => !item.customerName.includes('示例客户乙'))).toBe(true)

    // 统计按客户收窄：按客户的复用率只列自己的客户，物料的复用次数只数自己客户名下的 BOM
    const scopedStats = await loadMaterialUsageStats(payload, { limit: 20 }, scopedActor)
    expect(scopedStats.customers.length).toBeGreaterThan(0)
    expect(scopedStats.customers.every((item) => item.customerId === customerId)).toBe(true)
    expect(scopedStats.top.find((item) => item.materialId === materialB)?.reuseCount).toBe(1)

    // 路由同样收窄：同一个物料的使用记录接口，受限账号拿到的是收窄后的汇总与日志
    const url = `${ORIGIN}/api/materials/${materialB}/usage?limit=50`
    const adminResponse = await getMaterialUsageRoute(new Request(url, { headers: sessionHeaders(admin) } as never), {
      params: Promise.resolve({ id: materialB }),
    })
    expect(adminResponse.status).toBe(200)
    const adminBody = (await adminResponse.json()) as { items: Array<{ customerName: string }> }
    const scopedResponse = await getMaterialUsageRoute(new Request(url, { headers: sessionHeaders(scoped) } as never), {
      params: Promise.resolve({ id: materialB }),
    })
    expect(scopedResponse.status).toBe(200)
    const scopedBody = (await scopedResponse.json()) as { items: Array<{ customerName: string }> }
    expect(scopedBody.items.length).toBeLessThan(adminBody.items.length)
    expect(scopedBody.items.every((item) => !item.customerName.includes('示例客户乙'))).toBe(true)

    const scopedStatsResponse = await getUsageStatsRoute(new Request(`${ORIGIN}/api/materials/usage-stats`, { headers: sessionHeaders(scoped) } as never))
    expect(scopedStatsResponse.status).toBe(200)
    const scopedStatsBody = (await scopedStatsResponse.json()) as { stats: { customers: Array<{ customerId: string }> } }
    expect(scopedStatsBody.stats.customers.every((item) => item.customerId === customerId)).toBe(true)
    // 显式筛一个范围外的客户：数据范围与按客户筛叠加，筛了也数不出东西（不是把那个客户的数给出去）
    const outside = await loadMaterialUsageStats(payload, { customerId: otherCustomerId, limit: 20 }, scopedActor)
    expect(outside).toEqual({ top: [], singleUseCount: 0, customers: [] })
  })

  it('own 范围（对使用数据判为拒绝）：汇总与日志为空、统计为空，接口照常回 200 与空数据', async () => {
    const summary = await loadMaterialUsageSummary(payload, materialB, ownOnlyActor)
    expect(summary).toEqual({ bomCount: 0, projectCount: 0, firstUsedAt: null, lastUsedAt: null })
    const events = await listMaterialUsageEvents(payload, materialB, { page: 1, limit: 20 }, ownOnlyActor)
    expect(events).toEqual({ totalDocs: 0, items: [] })
    const stats = await loadMaterialUsageStats(payload, { limit: 20 }, ownOnlyActor)
    expect(stats).toEqual({ top: [], singleUseCount: 0, customers: [] })

    const response = await getMaterialUsageRoute(new Request(`${ORIGIN}/api/materials/${materialB}/usage`, { headers: sessionHeaders(ownOnly) } as never), {
      params: Promise.resolve({ id: materialB }),
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { summary: { bomCount: number }; items: unknown[] }
    expect(body.summary.bomCount).toBe(0)
    expect(body.items).toEqual([])
  })

  it('GET /api/materials/[id]/usage：汇总与分页日志；未登录 401、物料不存在 404', async () => {
    const url = `${ORIGIN}/api/materials/${materialB}/usage?limit=10`
    const response = await getMaterialUsageRoute(new Request(url, { headers: sessionHeaders(admin) } as never), {
      params: Promise.resolve({ id: materialB }),
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { summary: { bomCount: number }; items: Array<{ kind: string; projectName: string }>; pagination: { totalDocs: number } }
    expect(body.summary.bomCount).toBe(1)
    expect(body.items.length).toBeGreaterThan(0)
    expect(body.pagination.totalDocs).toBeGreaterThanOrEqual(2)

    const anonymous = await getMaterialUsageRoute(new Request(url), { params: Promise.resolve({ id: materialB }) })
    expect(anonymous.status).toBe(401)
    const missingId = randomUUID()
    const missing = await getMaterialUsageRoute(new Request(`${ORIGIN}/api/materials/${missingId}/usage`, { headers: sessionHeaders(admin) } as never), {
      params: Promise.resolve({ id: missingId }),
    })
    expect(missing.status).toBe(404)
  })

  it('GET /api/materials/usage-stats：统计三项都在；未登录 401', async () => {
    for (const query of ['', '?sort=code', `?customerId=${customerId}`]) {
      const response = await getUsageStatsRoute(new Request(`${ORIGIN}/api/materials/usage-stats${query}`, { headers: sessionHeaders(admin) } as never))
      expect(response.status).toBe(200)
      const body = (await response.json()) as { stats: { top: unknown[]; singleUseCount: number; customers: unknown[] } }
      expect(Array.isArray(body.stats.top)).toBe(true)
      expect(typeof body.stats.singleUseCount).toBe('number')
      expect(Array.isArray(body.stats.customers)).toBe(true)
    }
    const anonymous = await getUsageStatsRoute(new Request(`${ORIGIN}/api/materials/usage-stats`))
    expect(anonymous.status).toBe(401)
  })

  it('GET /api/bom/[id]/reuse：复用率数字；未登录 401', async () => {
    const response = await getBomReuseRoute(new Request(`${ORIGIN}/api/bom/${bomFileId}/reuse`, { headers: sessionHeaders(admin) } as never), {
      params: Promise.resolve({ id: bomFileId }),
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { reuse: { reuseRate: number | null; reusedRows: number; confirmedRows: number } }
    expect(body.reuse.confirmedRows).toBe(2)
    expect(body.reuse.reusedRows).toBe(1)
    expect(body.reuse.reuseRate).toBe(50)
    const anonymous = await getBomReuseRoute(new Request(`${ORIGIN}/api/bom/${bomFileId}/reuse`), { params: Promise.resolve({ id: bomFileId }) })
    expect(anonymous.status).toBe(401)
  })

  it('POST /api/admin/materials/usage/sync：管理员触发一轮；审计员 403；未登录 401', async () => {
    const denied = await syncUsageRoute(new Request(`${ORIGIN}/api/admin/materials/usage/sync`, { method: 'POST', headers: sessionHeaders(auditor) } as never))
    expect(denied.status).toBe(403)
    const anonymous = await syncUsageRoute(new Request(`${ORIGIN}/api/admin/materials/usage/sync`, { method: 'POST' }))
    expect(anonymous.status).toBe(401)

    const response = await syncUsageRoute(new Request(`${ORIGIN}/api/admin/materials/usage/sync`, { method: 'POST', headers: sessionHeaders(admin) } as never))
    expect(response.status).toBe(200)
    const body = (await response.json()) as { summary: { mode: string; batchId: string; watermark: string } }
    expect(['backfill', 'sync']).toContain(body.summary.mode)
    expect(body.summary.batchId).toBeTruthy()
    expect(body.summary.watermark).toBeTruthy()
  })

  it('GET /api/materials/usage-stats?customerId=<格式不对>：回零统计，不是 500', async () => {
    // 与转化统计的接口一致：不是 UUID 的客户 ID 查不出任何数据，不让数据库的报错变成 500
    const response = await getUsageStatsRoute(new Request(`${ORIGIN}/api/materials/usage-stats?customerId=abc`, { headers: sessionHeaders(admin) } as never))
    expect(response.status).toBe(200)
    expect(((await response.json()) as { stats: unknown }).stats).toEqual({ top: [], singleUseCount: 0, customers: [] })
    expect(await loadMaterialUsageStats(payload, { customerId: 'not-a-uuid', limit: 20 }, adminActor)).toEqual({ top: [], singleUseCount: 0, customers: [] })
  })

  it('聚合耗时：一次复用统计与一份 BOM 的复用率都是毫秒量级（无索引全表扫描会退化到秒级）', async () => {
    const startedStats = performance.now()
    await loadMaterialUsageStats(payload, { limit: 20 }, adminActor)
    const statsMs = performance.now() - startedStats
    const startedReuse = performance.now()
    await loadBomReuseSummary(payload, bomFileId)
    const reuseMs = performance.now() - startedReuse
    expect(statsMs).toBeLessThan(3000)
    expect(reuseMs).toBeLessThan(3000)
    // 实测数字打印出来，收进回报
    console.log(`[material-usage] stats=${statsMs.toFixed(1)}ms reuse=${reuseMs.toFixed(1)}ms`)
  })

  it('开放接口 GET /api/v1/materials/{id}/usage：materials:read 可读、无作用域 403、物料不存在 404', async () => {
    const readOnly = await createApiKey(payload, {
      name: `${marker}-ro`,
      scopes: ['materials:read'],
      ownerId: String(adminActor.id),
      actor: adminActor as never,
    })
    created.apiKeys.push(readOnly.id)
    const noScope = await createApiKey(payload, {
      name: `${marker}-noscope`,
      scopes: ['reports:read'],
      ownerId: String(adminActor.id),
      actor: adminActor as never,
    })
    created.apiKeys.push(noScope.id)

    const ok = await getV1MaterialUsage(
      new Request(`${ORIGIN}/api/v1/materials/${materialB}/usage`, { headers: { authorization: `Bearer ${readOnly.plainTextKey}` } }),
      { params: Promise.resolve({ id: materialB }) },
    )
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as { data: { bomCount: number; materialCode: string }; items: Array<{ projectName: string }>; pagination: { limit: number } }
    expect(body.data.materialCode).toBe(`MU-B-${marker}`)
    expect(body.data.bomCount).toBe(1)
    expect(body.items.length).toBeGreaterThan(0)
    expect(body.pagination.limit).toBe(20)

    const denied = await getV1MaterialUsage(
      new Request(`${ORIGIN}/api/v1/materials/${materialB}/usage`, { headers: { authorization: `Bearer ${noScope.plainTextKey}` } }),
      { params: Promise.resolve({ id: materialB }) },
    )
    expect(denied.status).toBe(403)

    const missingId = randomUUID()
    const missing = await getV1MaterialUsage(
      new Request(`${ORIGIN}/api/v1/materials/${missingId}/usage`, { headers: { authorization: `Bearer ${readOnly.plainTextKey}` } }),
      { params: Promise.resolve({ id: missingId }) },
    )
    expect(missing.status).toBe(404)
  })

  it('行删除的清理钩子跟着删除的事务走：删除回滚时现状与日志都还在，删除成功时现状清掉、日志记下', async () => {
    // 单独的一行（没有复核结论，所以删得掉）：直接写一条现状，模拟「现状还在而行被删」
    const lone = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFileId, customer: customerId, rowNo: 7, rawData: { refdes: 'D7', qty: 1 }, refdes: 'D7', qty: 1, currentStatus: 'unprocessed' },
      overrideAccess: true,
    })
    created.bomRows.push(String(lone.id))
    const usageCount = async () =>
      Number((await sqlRows<{ n: string }>(`SELECT count(*)::text AS n FROM material_usages WHERE bom_row_id = $1`, [String(lone.id)]))[0]!.n)
    const cleanupEvents = async () =>
      Number((await sqlRows<{ n: string }>(`SELECT count(*)::text AS n FROM material_usage_events WHERE sync_batch = 'cleanup:row-delete' AND material_id = $1`, [materialA]))[0]!.n)
    await sqlRows(
      `INSERT INTO material_usages (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
       VALUES ($1, $2, $3, $4, '示例项目一', 1, 1, now() - interval '2 days', now(), 'sync') ON CONFLICT (material_id, bom_row_id) DO NOTHING`,
      [materialA, bomFileId, String(lone.id), customerId],
    )
    const before = await cleanupEvents()

    // 回滚：删除与清理在同一个事务里，外层抛错时一起撤销——不会留下「行还在、日志却说它被删过」
    await runInTransaction(payload, async (transactional) => {
      await payload.delete({ collection: 'bom-rows', id: lone.id, overrideAccess: true, req: transactional })
      throw new Error('probe: roll the delete back')
    }).catch(() => undefined)
    expect(await usageCount()).toBe(1)
    expect(await cleanupEvents()).toBe(before)
    expect((await payload.findByID({ collection: 'bom-rows', id: lone.id, overrideAccess: true }).catch(() => null))?.id).toBe(lone.id)

    // 提交：删除成功，现状清掉、日志记下（行删掉之后外键把日志上的行置空，日志本身留着）
    await payload.delete({ collection: 'bom-rows', id: lone.id, overrideAccess: true })
    expect(await usageCount()).toBe(0)
    expect(await cleanupEvents()).toBe(before + 1)

    // 绕过钩子直接按 SQL 删行（测试收尾、维护脚本的做法）：现状跟着级联删掉，不以外键报错收场
    const raw = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFileId, customer: customerId, rowNo: 11, rawData: { refdes: 'D11', qty: 1 }, refdes: 'D11', qty: 1, currentStatus: 'unprocessed' },
      overrideAccess: true,
    })
    await sqlRows(
      `INSERT INTO material_usages (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
       VALUES ($1, $2, $3, $4, '示例项目一', 1, 1, now() - interval '2 days', now(), 'sync') ON CONFLICT (material_id, bom_row_id) DO NOTHING`,
      [materialA, bomFileId, String(raw.id), customerId],
    )
    await sqlRows(`DELETE FROM bom_rows WHERE id = $1`, [String(raw.id)])
    expect(Number((await sqlRows<{ n: string }>(`SELECT count(*)::text AS n FROM material_usages WHERE bom_row_id = $1`, [String(raw.id)]))[0]!.n)).toBe(0)
    expect(await cleanupEvents()).toBe(before + 1)
  })

  it('已有一轮在跑时后到的直接跳过：拿不到锁就回 skipped，水位不动、一条也不写', async () => {
    // 先在另一条连接上占住同一把咨询锁（与 services/usage.ts 的 SYNC_LOCK_ID 同一个数）
    const holder = await getDbPool().connect()
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [2026121901])
      const usagesBefore = await currentUsages()
      const store = memoryWatermarkStore()
      await store.set('2026-01-01T00:00:00.000Z')
      const result = await syncMaterialUsages(payload, { store, now: new Date() })
      expect(result.mode).toBe('skipped')
      expect(result.added + result.removed + result.updated).toBe(0)
      expect(result.rowsConsidered).toBe(0)
      expect(await store.get()).toBe('2026-01-01T00:00:00.000Z')
      expect(await currentUsages()).toEqual(usagesBefore)
    } finally {
      await holder.query('SELECT pg_advisory_unlock($1)', [2026121901])
      holder.release()
    }
    // 锁放开之后照常跑
    const after = await syncMaterialUsages(payload, { store: memoryWatermarkStore(), now: new Date() })
    expect(after.mode).toBe('backfill')
  })

  it('增量窗口：同一个水位存储跑两轮，第二轮只处理上一轮开始之后有新结论的行', async () => {
    // 行状态是「已确认」但还没有结论：同步不会给它建现状（当前结论没有确认任何料）；结论写出来之后下一轮才建
    const rowC = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFileId, customer: customerId, rowNo: 8, rawData: { refdes: 'D8', qty: 1 }, refdes: 'D8', qty: 1, currentStatus: 'confirmed' },
      overrideAccess: true,
    })
    created.bomRows.push(String(rowC.id))
    const rowCId = String(rowC.id)
    const store = memoryWatermarkStore()
    const usagesOfRowC = async () => (await sqlRows(`SELECT material_id FROM material_usages WHERE bom_row_id = $1`, [rowCId])).length

    // 第一轮：没有水位，等于回填，处理此前所有有结论的行（rowC 还没有结论）
    const first = await syncMaterialUsages(payload, { store, now: new Date() })
    expect(first.mode).toBe('backfill')
    expect(await usagesOfRowC()).toBe(0)
    const watermarkAfterFirst = await store.get()
    expect(watermarkAfterFirst).toBe(first.watermark)

    await review(rowCId, 'manual_bind', materialB, `${marker}-b5`)
    // 第二轮：窗口是 [上一轮开始时刻, 本轮开始时刻)，只有 rowC 这一条新结论
    const second = await syncMaterialUsages(payload, { store, now: new Date() })
    expect(second.mode).toBe('sync')
    expect(second.reviewsScanned).toBe(1)
    expect(second.rowsConsidered).toBe(1)
    expect(second.added).toBe(1)
    expect(second.removed + second.updated).toBe(0)
    expect(await usagesOfRowC()).toBe(1)
    expect(await store.get()).toBe(second.watermark)
    // 第三轮：窗口里没有新结论，什么都不做，水位照常推进
    const third = await syncMaterialUsages(payload, { store, now: new Date() })
    expect(third.mode).toBe('sync')
    expect(third.reviewsScanned).toBe(0)
    expect(third.added + third.removed + third.updated).toBe(0)
    expect(third.watermark > second.watermark).toBe(true)
    // 这一轮新增的行不改变此前几条用例依赖的数：rowC 上的现状在收尾时随物料一起删
  })
})
