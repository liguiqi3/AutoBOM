import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import {
  changeRequestFieldRows,
  createMaterialChangeRequest,
  decideMaterialChangeRequest,
  listMaterialChangeRequests,
  loadChangeRequestAccountNames,
  type MaterialChangeRequestType,
} from '@/modules/materials'
import { listNotifications, type NotificationKind } from '@/modules/notify'
import type { Material, MaterialChangeRequest } from '@/payload-types'
import { roleId } from '../helpers/roles'
import { settle } from '../helpers/settle'
import { lockTeardown } from '../helpers/teardownLock'

// 物料变更申请（物料变更申请新建入口这一轮，清单第 121 节）：
//   - 提交时核对拟变更内容：编码被占用、取值不合法、关联的类目节点与制造商不存在都在提交时拒绝；修改申请只留下真正改动的字段
//   - 审批时再核对：提交之后编码被占用、挂的类目被删、目标物料被删——如实拒绝，申请留在待审批，仍然可以驳回
//   - 两个审批同时到达同一条申请：后到的等先到的提交，按「已处理」拒绝
//   - 通知：提交之后能审批的人收到待审批（申请人自己不收）；通过或驳回之后申请人收到，驳回带原因
//   - 列表：按状态筛选、分页，条数是全量的；没有「物料：查看」的账号一条也看不到
// 用例自建的账号、角色、物料、类目、制造商、申请与通知全部按记下来的 ID 清理
describe('物料变更申请：提交时的核对、审批时的再核对、通知与列表', () => {
  const marker = `mcr-${randomBytes(4).toString('hex')}`
  const track = {
    users: [] as string[],
    roles: [] as string[],
    categories: [] as string[],
    manufacturers: [] as string[],
    materials: [] as string[],
    requests: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let engineerA: Record<string, unknown>
  let engineerB: Record<string, unknown>
  let plainUser: Record<string, unknown>
  let auditor: Record<string, unknown>
  let adminUser: Record<string, unknown>
  let noReadUser: Record<string, unknown>

  const code = (suffix: string) => `${marker}-${suffix}`
  const idOf = (doc: { id: unknown }) => String(doc.id)

  const loadActor = async (id: string) =>
    (await payload.findByID({ collection: 'users', id, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

  const makeMaterial = async (suffix: string, extra: Record<string, unknown> = {}) => {
    const doc = (await payload.create({
      collection: 'materials',
      data: {
        materialCode: code(suffix),
        normalizedName: `${marker} ${suffix}`,
        category: '电阻',
        manufacturer: 'YAGEO',
        manufacturerPN: code(`PN-${suffix}`),
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
        ...extra,
      },
      overrideAccess: true,
    })) as Material
    track.materials.push(String(doc.id))
    return doc
  }

  type SubmitInput = {
    requestType: MaterialChangeRequestType
    targetMaterialId?: string | null
    duplicateMaterialId?: string | null
    proposedChanges: Record<string, unknown>
    reason: string
  }
  // 默认由工程师 A 提交；建出来的申请记下来，收尾时删
  const submit = async (input: SubmitInput, user: Record<string, unknown> = engineerA) => {
    const doc = await createMaterialChangeRequest(payload, { ...input, user: user as never })
    track.requests.push(String(doc.id))
    return doc as MaterialChangeRequest
  }
  const decide = (id: string, action: 'approve' | 'reject', user: Record<string, unknown>, note = '') =>
    decideMaterialChangeRequest(payload, { id, action, note, user: user as never })
  const requestById = async (id: string) =>
    (await payload.findByID({ collection: 'material-change-requests', id, depth: 0, overrideAccess: true })) as {
      requestType: string
      status: string
      proposedChanges: unknown
      previousChanges?: unknown
      targetMaterial?: string | null
      duplicateMaterial?: string | null
    }
  const materialById = async (id: string) => (await payload.findByID({ collection: 'materials', id, depth: 0, overrideAccess: true })) as Material
  // 改动之前的值与拟变更内容都是 json 列：不写时读回来是 SQL 的 NULL
  const previousOf = async (id: string) => (await requestById(id)).previousChanges ?? null
  // 一条申请名下的审批审计（最后一条就是最近一次审批）
  const decisionAuditOf = async (id: string) =>
    (
      await getDbPool().query<{ action: string; before_data: Record<string, unknown> | null; after_data: Record<string, unknown> | null }>(
        'SELECT action, before_data, after_data FROM audit_logs WHERE target_id = $1 ORDER BY created_at',
        [id],
      )
    ).rows.at(-1)

  beforeAll(async () => {
    payload = await getPayloadClient()
    const makeUser = async (tag: string, role: string) => {
      const email = `${marker}-${tag}@autobom.test`
      const user = await payload.create({
        collection: 'users',
        data: { email, username: `${marker}_${tag}`, password: 'TestPassword123!', role, status: 'active', _verified: true },
        overrideAccess: true,
      })
      track.users.push(String(user.id))
      return loadActor(String(user.id))
    }
    engineerA = await makeUser('engA', await roleId(payload, 'engineer'))
    engineerB = await makeUser('engB', await roleId(payload, 'engineer'))
    plainUser = await makeUser('plain', await roleId(payload, 'user'))
    auditor = await makeUser('auditor', await roleId(payload, 'auditor'))
    adminUser = await makeUser('admin', await roleId(payload, 'admin'))
    // 只有「BOM：查看」的自建角色：没有「物料：查看」，变更申请一条也不该看到
    const role = await payload.create({
      collection: 'roles',
      data: {
        name: `集成用例：看不到物料 ${marker}`,
        code: `mcr-no-read-${marker}`,
        permissions: ['bom.read'],
        dataScope: 'all',
        isSystem: false,
        status: 'active',
      },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    noReadUser = await makeUser('noread', String(role.id))
  }, 60_000)

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删，放进一个事务。
    // 待审批的通知发给库里所有持「物料：维护」的启用账号（可能是别的用例文件的账号），所以通知按「本用例的申请名下」删
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      const ids = async (sql: string, values: unknown[]) => (await client.query<{ id: string }>(sql, values)).rows.map((row) => row.id)
      const noticeIds = await ids('SELECT id FROM notifications WHERE target_id = ANY($1::text[])', [track.requests])
      if (noticeIds.length > 0) await client.query('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [noticeIds])
      // 兜底：本用例账号提交的、没记下来的申请
      const requests = [
        ...new Set([...track.requests, ...(await ids('SELECT id FROM material_change_requests WHERE requested_by_id = ANY($1::uuid[])', [track.users]))]),
      ]
      const materials = [
        ...new Set([...track.materials, ...(await ids('SELECT id FROM materials WHERE material_code LIKE $1', [`${marker}-%`]))]),
      ]
      await client.query('DELETE FROM material_change_requests WHERE id = ANY($1::uuid[])', [requests])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        track.users,
        [...requests, ...materials, ...track.categories, ...track.manufacturers],
      ])
      // 合并通过之后主物料上会多出别名
      await client.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [materials])
      await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [materials])
      await client.query('DELETE FROM material_change_requests WHERE target_material_id = ANY($1::uuid[]) OR duplicate_material_id = ANY($1::uuid[])', [
        materials,
      ])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materials])
      await client.query('DELETE FROM material_categories WHERE id = ANY($1::uuid[])', [track.categories])
      await client.query('DELETE FROM manufacturers WHERE id = ANY($1::uuid[])', [track.manufacturers])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
      await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })

  it('提交时核对拟变更内容：编码被占用、取值不合法、关联记录不存在都在提交时拒绝；修改申请只留下真正改动的字段', async () => {
    const a = await makeMaterial('A')
    const b = await makeMaterial('B')
    const category = await payload.create({
      collection: 'material-categories',
      data: { code: code('CAT'), name: `${marker} 电容`, parameterTemplate: [] },
      overrideAccess: true,
    })
    track.categories.push(String(category.id))
    const manufacturer = await payload.create({
      collection: 'manufacturers',
      data: { code: code('MFR'), name: `${marker} MFR`, aliases: [], tier: 'standard' },
      overrideAccess: true,
    })
    track.manufacturers.push(String(manufacturer.id))
    const inactive = await makeMaterial('OFF', { isActive: false, lifecycleStatus: 'eol' })
    const before = track.requests.length

    // 新建：物料编码已经被别的物料占用（此前不拦，要到审批那一刻才由唯一约束报错）
    await expect(submit({ requestType: 'create', proposedChanges: { materialCode: a.materialCode, normalizedName: `${marker} 重复` }, reason: '编码重复' })).rejects.toMatchObject({
      status: 422,
      message: `物料编码已存在：${a.materialCode}。`,
    })
    // 新建：缺标准名称；生命周期给了范围外的值；文字字段给了对象（数字按文字处理，不拒——此前就是这么存的）
    await expect(submit({ requestType: 'create', proposedChanges: { materialCode: code('X1') }, reason: '缺名称' })).rejects.toMatchObject({
      status: 422,
      message: '新建物料申请必须填写物料编码与标准名称。',
    })
    await expect(
      submit({ requestType: 'create', proposedChanges: { materialCode: code('X2'), normalizedName: 'x', lifecycleStatus: 'retired' }, reason: '生命周期乱填' }),
    ).rejects.toMatchObject({ status: 422, message: '拟变更内容的字段 lifecycleStatus 取值不合法。' })
    await expect(
      submit({ requestType: 'create', proposedChanges: { materialCode: code('X3'), normalizedName: 'x', manufacturerPN: { pn: 1 } }, reason: '料号给成对象' }),
    ).rejects.toMatchObject({ status: 422, message: '拟变更内容的字段 manufacturerPN 取值不合法。' })
    await expect(
      submit({ requestType: 'create', proposedChanges: { materialCode: code('X6'), normalizedName: 'x', isActive: 'yes' }, reason: '有效物料给成文字' }),
    ).rejects.toMatchObject({ status: 422, message: '拟变更内容的字段 isActive 取值不合法。' })
    // 新建：所属类目、制造商主数据不存在
    await expect(
      submit({ requestType: 'create', proposedChanges: { materialCode: code('X4'), normalizedName: 'x', categoryNode: randomUUID() }, reason: '类目不存在' }),
    ).rejects.toMatchObject({ status: 422, message: '拟变更的所属类目不存在。' })
    await expect(
      submit({ requestType: 'create', proposedChanges: { materialCode: code('X5'), normalizedName: 'x', manufacturerRef: randomUUID() }, reason: '制造商不存在' }),
    ).rejects.toMatchObject({ status: 422, message: '拟变更的制造商主数据不存在。' })

    // 新建：关联记录存在就能提交；文字去首尾空白，没填的可选字段不写进拟变更内容，数字按文字存
    const created = await submit({
      requestType: 'create',
      proposedChanges: {
        materialCode: code('NEW'),
        normalizedName: `  ${marker} 新物料  `,
        categoryNode: category.id,
        manufacturerRef: manufacturer.id,
        manufacturer: '',
        manufacturerPN: 12345,
        defaultPackage: '   ',
      },
      reason: '新项目要用',
    })
    expect(created.status, 'CREATE_STATUS').toBe('pending')
    expect(created.proposedChanges, 'CREATE_CHANGES').toEqual({
      materialCode: code('NEW'),
      normalizedName: `${marker} 新物料`,
      categoryNode: String(category.id),
      manufacturerRef: String(manufacturer.id),
      manufacturerPN: '12345',
    })

    // 修改：给的字段与当前值一样（只是多了首尾空白）——没有需要变更的字段
    await expect(
      submit({
        requestType: 'update',
        targetMaterialId: String(a.id),
        proposedChanges: { defaultPackage: `  ${a.defaultPackage} `, materialCode: a.materialCode, isActive: true },
        reason: '什么都没改',
      }),
    ).rejects.toMatchObject({ status: 422, message: '修改申请至少需要提供一个变更字段。' })
    // 修改：只留下真正改动的字段，空串表示清空
    const update = await submit({
      requestType: 'update',
      targetMaterialId: String(a.id),
      proposedChanges: { defaultPackage: ' 0805 ', category: '', materialCode: a.materialCode, lifecycleStatus: 'trial' },
      reason: '封装写错了',
    })
    expect(update.proposedChanges, 'UPDATE_CHANGES').toEqual({ defaultPackage: '0805', category: '', lifecycleStatus: 'trial' })
    // 修改：编码要改成的那个已经被别的物料占用
    await expect(
      submit({ requestType: 'update', targetMaterialId: String(a.id), proposedChanges: { materialCode: b.materialCode }, reason: '改编码' }),
    ).rejects.toMatchObject({ status: 422, message: `物料编码已存在：${b.materialCode}。` })

    // 停用：物料已经是停用状态；合并：重复物料已经是停用状态（批的时候会被拒，提交时就拦住）
    await expect(submit({ requestType: 'deprecate', targetMaterialId: String(inactive.id), proposedChanges: {}, reason: '停用' })).rejects.toMatchObject({
      status: 422,
      message: '这个物料已经是停用状态，不用再提停用申请。',
    })
    await expect(
      submit({ requestType: 'merge', targetMaterialId: String(a.id), duplicateMaterialId: String(inactive.id), proposedChanges: {}, reason: '合并' }),
    ).rejects.toMatchObject({ status: 422, message: '待合并物料已处于停用状态。' })

    // 被拒绝的那几次没有留下申请
    expect(track.requests.length, 'REJECTED_LEFT_NOTHING').toBe(before + 2)
  }, 60_000)

  it('审批时再核对：提交之后编码被占用、挂的类目被删、目标物料被删——如实拒绝，申请留在待审批，仍然可以驳回', async () => {
    const target = await makeMaterial('T')
    const category = await payload.create({
      collection: 'material-categories',
      data: { code: code('CAT2'), name: `${marker} 二极管`, parameterTemplate: [] },
      overrideAccess: true,
    })
    track.categories.push(String(category.id))
    const manufacturer = await payload.create({
      collection: 'manufacturers',
      data: { code: code('MFR2'), name: `${marker} MFR2`, aliases: [], tier: 'standard' },
      overrideAccess: true,
    })
    track.manufacturers.push(String(manufacturer.id))

    // 新建申请提交之后，有人直接建了同编码的物料
    const createReq = await submit({
      requestType: 'create',
      proposedChanges: { materialCode: code('LATE'), normalizedName: `${marker} 后建的` },
      reason: '新建',
    })
    await makeMaterial('LATE')
    await expect(decide(String(createReq.id), 'approve', engineerB), 'APPROVE_CODE_TAKEN').rejects.toMatchObject({
      status: 422,
      message: `物料编码已经被占用：${code('LATE')}，这条申请无法通过；请驳回它。`,
    })
    expect((await requestById(String(createReq.id))).status, 'STILL_PENDING').toBe('pending')
    // 驳回仍然可以
    const rejected = await decide(String(createReq.id), 'reject', engineerB, '编码已被占用')
    expect(rejected.request.status, 'REJECT_AFTER_REFUSED').toBe('rejected')

    // 修改申请挂的类目节点在提交之后被删掉（没有物料引用它，删得掉；这个关联只记在拟变更内容里）；
    // 新建申请挂的类目、制造商也一样——先提出来，再删掉那两条记录
    const updateReq = await submit({
      requestType: 'update',
      targetMaterialId: String(target.id),
      proposedChanges: { categoryNode: category.id },
      reason: '挂到类目上',
    })
    const createCategoryReq = await submit({
      requestType: 'create',
      proposedChanges: { materialCode: code('LATE2'), normalizedName: `${marker} 挂了类目的新物料`, categoryNode: category.id },
      reason: '新建并挂到类目',
    })
    const createManufacturerReq = await submit({
      requestType: 'create',
      proposedChanges: { materialCode: code('LATE3'), normalizedName: `${marker} 挂了制造商的新物料`, manufacturerRef: manufacturer.id },
      reason: '新建并挂到制造商',
    })
    // 删掉之后 ID 仍留在清单里：收尾时按 ID 删是空操作，而删除写下的审计行要靠这些 ID 清掉
    await payload.delete({ collection: 'material-categories', id: category.id, overrideAccess: true })
    await payload.delete({ collection: 'manufacturers', id: manufacturer.id, overrideAccess: true })
    await expect(decide(String(updateReq.id), 'approve', engineerB), 'APPROVE_CATEGORY_GONE').rejects.toMatchObject({
      status: 422,
      message: '拟变更的所属类目已不存在，这条申请无法通过；请驳回它。',
    })
    expect((await requestById(String(updateReq.id))).status, 'UPDATE_STILL_PENDING').toBe('pending')
    // 物料没有被改动
    const targetAfter = await materialById(String(target.id))
    expect(targetAfter.categoryNode ?? null, 'CATEGORY_NOT_WRITTEN').toBeNull()
    expect(targetAfter.defaultPackage, 'PACKAGE_UNTOUCHED').toBe('0603')

    // 新建申请挂的类目、制造商在提交之后被删掉：通过时同样拦住（批下去建不出物料），没有建出物料
    await expect(decide(String(createCategoryReq.id), 'approve', engineerB), 'APPROVE_CREATE_CATEGORY_GONE').rejects.toMatchObject({
      status: 422,
      message: '拟变更的所属类目已不存在，这条申请无法通过；请驳回它。',
    })
    await expect(decide(String(createManufacturerReq.id), 'approve', engineerB), 'APPROVE_MANUFACTURER_GONE').rejects.toMatchObject({
      status: 422,
      message: '拟变更的制造商主数据已不存在，这条申请无法通过；请驳回它。',
    })
    expect((await requestById(String(createCategoryReq.id))).status, 'CREATE_STILL_PENDING').toBe('pending')
    expect(
      (await payload.count({ collection: 'materials', where: { materialCode: { in: [code('LATE2'), code('LATE3')] } }, overrideAccess: true })).totalDocs,
      'CREATE_NOT_BUILT',
    ).toBe(0)

    // 目标物料在提交之后被删掉：外键把申请上的关联置空，审批时如实说申请缺目标
    const doomed = await makeMaterial('DOOMED')
    const orphan = await submit({
      requestType: 'update',
      targetMaterialId: String(doomed.id),
      proposedChanges: { defaultPackage: '0805' },
      reason: '改一个马上要删的物料',
    })
    await payload.delete({ collection: 'materials', id: doomed.id, overrideAccess: true })
    expect((await requestById(String(orphan.id))).targetMaterial ?? null, 'TARGET_CLEARED_BY_FK').toBeNull()
    await expect(decide(String(orphan.id), 'approve', engineerB), 'APPROVE_TARGET_GONE').rejects.toMatchObject({
      status: 422,
      message: '申请缺少目标物料。',
    })
    expect((await requestById(String(orphan.id))).status, 'ORPHAN_STILL_PENDING').toBe('pending')
  }, 60_000)

  it('并发：一个审批还在进行时，另一个审批要等它结束；后到的按「已处理」拒绝，物料与记录都只动一次', async () => {
    const target = await makeMaterial('RACE')
    const race = await submit({ requestType: 'update', targetMaterialId: String(target.id), proposedChanges: { defaultPackage: '1206' }, reason: '并发审批' })
    const raceId = String(race.id)
    // 发出去的两次审批：用例中途失败时也要等它们结束，再还连接、再清理
    const inFlight: Promise<unknown>[] = []

    // 另一个连接锁住目标物料那一行、不提交：先到的审批走到改物料那一步就停在这里（相当于它还在进行中）
    const blocker = await getDbPool().connect()
    // 看别人在等什么锁要另开一个连接
    const probe = await getDbPool().connect().catch((error: unknown) => {
      blocker.release()
      throw error
    })
    // 此刻在等锁的会话（锁的类型、等的是什么、正在执行的语句）
    const waitingSessions = async () =>
      (
        await probe.query(
          `SELECT l.locktype, l.granted, a.wait_event_type, left(a.query, 160) AS query
             FROM pg_locks l
             JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted AND a.datname = current_database()`,
        )
      ).rows
    // 等到库里出现「没拿到锁、在等」且满足条件的会话为止（最多 5 秒）；没等到时把在等的会话原样报出来
    const waitFor = async (condition: string, label: string) => {
      let waiting = 0
      for (let attempt = 0; attempt < 100 && waiting === 0; attempt += 1) {
        const { rows } = await probe.query(
          `SELECT count(*)::int AS n
             FROM pg_locks l
             JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted AND a.datname = current_database() AND ${condition}`,
        )
        waiting = Number(rows[0]?.n ?? 0)
        if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(waiting === 0 ? await waitingSessions() : [], label).toEqual([])
    }

    try {
      await blocker.query('BEGIN')
      await blocker.query('SELECT id FROM materials WHERE id = $1 FOR UPDATE', [String(target.id)])

      // 先到的审批：通过。等它确实停在改物料那一步（这时它拿住这条申请的咨询锁）
      const first = settle(decide(raceId, 'approve', engineerB))
      inFlight.push(first)
      await waitFor(`a.wait_event_type = 'Lock' AND a.query ILIKE 'update "materials"%'`, 'FIRST_DECISION_IN_FLIGHT')

      // 后到的审批：驳回（同一个人手快点了两次）。它要等先到的放开这条申请的锁
      const second = settle(decide(raceId, 'reject', engineerB, '两个人同时点了'))
      inFlight.push(second)
      await waitFor(`l.locktype = 'advisory' AND a.query ILIKE '%pg_advisory_lock%'`, 'SECOND_DECISION_WAITS_FOR_LOCK')
      // 等着的时候什么都没提交
      expect((await requestById(raceId)).status, 'NOTHING_COMMITTED_WHILE_WAITING').toBe('pending')
      expect((await materialById(String(target.id))).defaultPackage, 'NOTHING_COMMITTED_WHILE_WAITING').toBe('0603')

      // 放开物料那一行：先到的批完、提交
      await blocker.query('COMMIT')
      expect(await first, 'FIRST_DECISION_GOES_THROUGH').toMatchObject({ settled: 'resolved' })

      // 后到的拿到锁之后读到「已通过」：按已处理拒绝，事务整体回滚
      expect(await second, 'SECOND_DECISION_REFUSED').toMatchObject({ settled: 'rejected' })
      expect((await second).error, 'SECOND_DECISION_REFUSED_AS_DECIDED').toMatchObject({ status: 422, message: '该变更申请已处理，不能重复审批。' })
      expect((await requestById(raceId)).status, 'FIRST_DECISION_KEPT').toBe('approved')
      expect((await materialById(String(target.id))).defaultPackage, 'MATERIAL_CHANGED_ONCE').toBe('1206')
      // 被拒绝的那一次没有留下审计，也没有发出通知
      const audits = await getDbPool().query<{ action: string }>('SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY created_at', [raceId])
      expect(audits.rows.map((row) => row.action), 'ONE_DECISION_AUDIT').toEqual(['create_material_change_request', 'approve_material_change_request'])
      const ofRace = async (kind: NotificationKind) =>
        (await listNotifications(payload, { id: String(engineerA.id) }, { kind, limit: 50 }, 'zh')).items.filter(
          (item) => (item.data as { requestId?: string } | null)?.requestId === raceId,
        ).length
      expect(await ofRace('material_change_approved'), 'ONE_NOTICE').toBe(1)
      expect(await ofRace('material_change_rejected'), 'NO_NOTICE_FROM_REFUSED_DECISION').toBe(0)
    } finally {
      // 用例中途失败时：先放开物料那一行，等发出去的审批都结束，再还连接（不能让它们与收尾的清理撞在一起）
      await blocker.query('ROLLBACK').catch(() => undefined)
      await Promise.allSettled(inFlight)
      blocker.release()
      probe.release()
    }
  }, 60_000)

  it('通知：提交之后能审批的人收到待审批（申请人自己不收）；通过或驳回之后申请人收到，驳回带原因', async () => {
    const target = await makeMaterial('N1')
    // 这一轮的三类通知都以申请的 ID 作为关联记录；按它找出「这一条申请名下」的通知
    const noticesFor = async (account: Record<string, unknown>, kind: NotificationKind, requestId: string) =>
      (await listNotifications(payload, { id: String(account.id) }, { kind, limit: 50 }, 'zh')).items.filter(
        (item) => (item.data as { requestId?: string } | null)?.requestId === requestId,
      )
    const nameOf = (account: Record<string, unknown>) => String(account.username)

    const updateReq = await submit({
      requestType: 'update',
      targetMaterialId: String(target.id),
      proposedChanges: { defaultPackage: '0805' },
      reason: '封装写错了',
    })
    const updateId = String(updateReq.id)
    // 审批人收到；申请人自己、没有维护权限的账号不收
    const forApprover = await noticesFor(engineerB, 'material_change_requested', updateId)
    expect(forApprover, 'APPROVER_NOTIFIED').toHaveLength(1)
    expect(forApprover[0], 'REQUESTED_NOTICE').toMatchObject({
      tone: 'warn',
      title: '物料变更申请待审批',
      link: `/materials/governance?tab=requests&focus=${updateId}`,
    })
    expect(forApprover[0].body, 'REQUESTED_BODY').toBe(`${nameOf(engineerA)} 提交了一条修改物料申请（${target.materialCode}），等你审批。`)
    expect(await noticesFor(engineerA, 'material_change_requested', updateId), 'REQUESTER_NOT_NOTIFIED').toHaveLength(0)
    expect(await noticesFor(plainUser, 'material_change_requested', updateId), 'PLAIN_NOT_NOTIFIED').toHaveLength(0)
    expect(await noticesFor(auditor, 'material_change_requested', updateId), 'AUDITOR_NOT_NOTIFIED').toHaveLength(0)

    // 通过之后申请人收到；审批人不是申请人，不收「已通过」
    await decide(updateId, 'approve', engineerB)
    const approved = await noticesFor(engineerA, 'material_change_approved', updateId)
    expect(approved, 'REQUESTER_APPROVED_NOTICE').toHaveLength(1)
    expect(approved[0], 'APPROVED_NOTICE').toMatchObject({ tone: 'info', title: '物料变更申请已通过' })
    expect(approved[0].body, 'APPROVED_BODY').toBe(`${nameOf(engineerB)} 通过了你提交的修改物料申请（${target.materialCode}）。`)
    expect(await noticesFor(engineerB, 'material_change_approved', updateId), 'APPROVER_NOT_NOTIFIED_AGAIN').toHaveLength(0)
    // 物料真的改了
    expect((await materialById(String(target.id))).defaultPackage, 'MATERIAL_UPDATED').toBe('0805')

    // 处理过的申请不能再批：第二次审批被拒绝，也不会再多出一条通知
    const again = await settle(decide(updateId, 'approve', engineerB))
    expect(again, 'DECIDE_TWICE_REFUSED').toMatchObject({ settled: 'rejected' })
    expect(again.error, 'DECIDE_TWICE_REFUSED_AS_DECIDED').toMatchObject({ status: 422, message: '该变更申请已处理，不能重复审批。' })
    expect(await noticesFor(engineerA, 'material_change_approved', updateId), 'NO_EXTRA_NOTICE').toHaveLength(1)

    // 驳回带原因
    const deprecateReq = await submit({ requestType: 'deprecate', targetMaterialId: String(target.id), proposedChanges: {}, reason: '这个料不用了' })
    await decide(String(deprecateReq.id), 'reject', engineerB, '还在用，不能停')
    const rejected = await noticesFor(engineerA, 'material_change_rejected', String(deprecateReq.id))
    expect(rejected, 'REQUESTER_REJECTED_NOTICE').toHaveLength(1)
    expect(rejected[0], 'REJECTED_NOTICE').toMatchObject({ tone: 'danger', title: '物料变更申请被驳回' })
    expect(rejected[0].body, 'REJECTED_BODY').toBe(`${nameOf(engineerB)} 驳回了你提交的停用物料申请（${target.materialCode}）：还在用，不能停`)
    // 物料没有被动
    expect((await materialById(String(target.id))).isActive, 'MATERIAL_UNTOUCHED').toBe(true)

    // 合并申请的通知列出主物料与重复物料两条编码
    const primary = await makeMaterial('P1')
    const duplicate = await makeMaterial('P2')
    const mergeReq = await submit({
      requestType: 'merge',
      targetMaterialId: String(primary.id),
      duplicateMaterialId: String(duplicate.id),
      proposedChanges: {},
      reason: '同一个料录了两遍',
    })
    const mergeNotices = await noticesFor(engineerB, 'material_change_requested', String(mergeReq.id))
    expect(mergeNotices[0]?.body, 'MERGE_BODY').toBe(
      `${nameOf(engineerA)} 提交了一条合并重复物料申请（${primary.materialCode}、${duplicate.materialCode}），等你审批。`,
    )

    // 申请人不能审批自己提交的申请（物料工程师也不行）：拒绝之后申请留在待审批，别人照常能批
    const self = await settle(decide(String(mergeReq.id), 'approve', engineerA))
    expect(self, 'SELF_APPROVAL_REFUSED').toMatchObject({ settled: 'rejected' })
    expect(self.error, 'SELF_APPROVAL_REFUSED_AS_OWN').toMatchObject({
      status: 403,
      message: '不能审批自己提交的物料变更申请，请由其他物料工程师或管理员审批。',
    })
    expect((await requestById(String(mergeReq.id))).status, 'SELF_APPROVAL_LEFT_PENDING').toBe('pending')

    // 系统管理员审批自己提交的申请：没有别人需要被通知，提交时别的审批人照常收到待审批
    const own = await submit({ requestType: 'update', targetMaterialId: String(primary.id), proposedChanges: { category: '电容' }, reason: '管理员自己提的' }, adminUser)
    expect((await noticesFor(engineerB, 'material_change_requested', String(own.id))).length, 'OTHERS_NOTIFIED').toBe(1)
    await decide(String(own.id), 'approve', adminUser)
    expect(await noticesFor(adminUser, 'material_change_approved', String(own.id)), 'NO_SELF_NOTICE').toHaveLength(0)
  }, 60_000)

  it('列表：按状态筛选、分页，条数是全量的；没有「物料：查看」的账号一条也看不到；逐字段的变化按类型给出', async () => {
    const target = await makeMaterial('L1')
    const keep = await submit({ requestType: 'update', targetMaterialId: String(target.id), proposedChanges: { defaultPackage: '0805' }, reason: '留作待审批' })
    const toApprove = await submit({ requestType: 'deprecate', targetMaterialId: String(target.id), proposedChanges: {}, reason: '批掉' })
    const toReject = await submit({ requestType: 'deprecate', targetMaterialId: String(target.id), proposedChanges: {}, reason: '驳掉' })
    await decide(String(toApprove.id), 'approve', engineerB)
    await decide(String(toReject.id), 'reject', engineerB, '不行')

    const all = await listMaterialChangeRequests(payload, engineerB as never, {})
    expect(all.docs.map(idOf), 'DEFAULT_LIST').toEqual(expect.arrayContaining([idOf(keep), idOf(toApprove), idOf(toReject)]))
    expect(all.pending, 'PENDING_TOTAL').toBeGreaterThanOrEqual(1)
    expect(all.all, 'ALL_TOTAL').toBeGreaterThanOrEqual(3)
    expect(all.limit, 'DEFAULT_LIMIT').toBe(20)

    const pendingOnly = await listMaterialChangeRequests(payload, engineerB as never, { status: 'pending', limit: 5 })
    expect(pendingOnly.docs.map((doc) => doc.status === 'pending'), 'PENDING_FILTER').not.toContain(false)
    expect(pendingOnly.docs.map(idOf), 'PENDING_HAS_MINE').toContain(idOf(keep))
    const approvedOnly = await listMaterialChangeRequests(payload, engineerB as never, { status: 'approved', limit: 100 })
    expect(approvedOnly.docs.map(idOf), 'APPROVED_HAS_MINE').toContain(idOf(toApprove))
    expect(approvedOnly.docs.map((doc) => doc.status === 'approved'), 'APPROVED_FILTER').not.toContain(false)
    const rejectedOnly = await listMaterialChangeRequests(payload, engineerB as never, { status: 'rejected', limit: 100 })
    expect(rejectedOnly.docs.map(idOf), 'REJECTED_HAS_MINE').toContain(idOf(toReject))
    expect(rejectedOnly.docs.map((doc) => doc.status === 'rejected'), 'REJECTED_FILTER').not.toContain(false)
    // 不认识的状态当成不筛选
    expect((await listMaterialChangeRequests(payload, engineerB as never, { status: 'everything' })).totalDocs, 'UNKNOWN_STATUS_IGNORED').toBe(all.all)

    // 分页：每页 2 条，第二页接着第一页；页大小上限 100
    const first = await listMaterialChangeRequests(payload, engineerB as never, { limit: 2, page: 1 })
    const second = await listMaterialChangeRequests(payload, engineerB as never, { limit: 2, page: 2 })
    expect(first.docs, 'FIRST_PAGE_SIZE').toHaveLength(Math.min(2, first.totalDocs))
    expect(second.page, 'SECOND_PAGE').toBe(2)
    expect(second.docs.map(idOf), 'PAGES_DO_NOT_OVERLAP').not.toContain(idOf(first.docs[0]))
    expect((await listMaterialChangeRequests(payload, engineerB as never, { limit: 500 })).limit, 'LIMIT_CAPPED').toBe(100)

    // 只读账号（有「物料：查看」）看得到；没有这个权限点的账号被访问策略拒绝（Forbidden）——
    // 本地接口不带 overrideAccess 时不是「返回空」，是直接拒；页面在取数之前先按权限点拦下
    expect((await listMaterialChangeRequests(payload, auditor as never, { status: 'pending' })).docs.length, 'READ_ONLY_CAN_LIST').toBeGreaterThanOrEqual(1)
    await expect(listMaterialChangeRequests(payload, noReadUser as never, {}), 'NO_READ_ACCESS').rejects.toMatchObject({ name: 'Forbidden' })

    // 申请人、审批人的叫法按记录 ID 另查（申请上的关系按当前账号的读取权限展开，多数账号拿到的只有 ID）；
    // 不存在的账号没有这一项；没有要查的 ID 时不查库
    const ghost = randomUUID()
    const userId = (account: Record<string, unknown>) => String(account.id)
    const accountNames = await loadChangeRequestAccountNames(payload, [userId(engineerA), userId(engineerB), ghost, null, undefined])
    expect(accountNames[userId(engineerA)], 'ACCOUNT_NAME').toBe(String(engineerA.username))
    expect(accountNames[userId(engineerB)], 'ACCOUNT_NAME_DECIDER').toBe(String(engineerB.username))
    expect(ghost in accountNames, 'ACCOUNT_NAME_ABSENT').toBe(false)
    expect(await loadChangeRequestAccountNames(payload, []), 'ACCOUNT_NAMES_EMPTY').toEqual({})

    // 逐字段的变化：修改申请取目标物料此刻的值做当前值；新建只有拟改为；停用是固定的两项；合并没有逐字段的变化
    expect(
      changeRequestFieldRows({ requestType: 'update', status: 'pending', proposedChanges: { defaultPackage: '0805', notAField: 1 } }, { defaultPackage: '0603' }),
      'UPDATE_ROWS',
    ).toEqual([{ field: 'defaultPackage', from: '0603', to: '0805' }])
    // 目标物料已经不在了：没有当前值可取
    expect(changeRequestFieldRows({ requestType: 'update', status: 'pending', proposedChanges: { defaultPackage: '0805' } }, null), 'UPDATE_ROWS_NO_TARGET').toEqual([
      { field: 'defaultPackage', from: undefined, to: '0805' },
    ])
    expect(changeRequestFieldRows({ requestType: 'create', proposedChanges: { materialCode: 'X', normalizedName: 'Y' } }, null), 'CREATE_ROWS').toEqual([
      { field: 'materialCode', from: undefined, to: 'X' },
      { field: 'normalizedName', from: undefined, to: 'Y' },
    ])
    expect(changeRequestFieldRows({ requestType: 'deprecate', status: 'pending', proposedChanges: {} }, { lifecycleStatus: 'active' }), 'DEPRECATE_ROWS').toEqual([
      { field: 'isActive', from: true, to: false },
      { field: 'lifecycleStatus', from: 'active', to: 'eol' },
    ])
    expect(changeRequestFieldRows({ requestType: 'merge', proposedChanges: {} }, null), 'MERGE_ROWS').toEqual([])

    // 已通过的申请显示「改之前 → 改之后」：旧值是审批那一刻记在申请上的（previousChanges），不看物料此刻的值——
    // 物料此刻的值已经是改动之后的样子（实测显示成「0805 → 0805」），或者此后又被别的申请改过
    expect(
      changeRequestFieldRows(
        { requestType: 'update', status: 'approved', proposedChanges: { defaultPackage: '0805' }, previousChanges: { defaultPackage: '0603' } },
        { defaultPackage: '0805' },
      ),
      'UPDATE_ROWS_APPROVED',
    ).toEqual([{ field: 'defaultPackage', from: '0603', to: '0805' }])
    expect(
      changeRequestFieldRows(
        { requestType: 'update', status: 'approved', proposedChanges: { defaultPackage: '0805' }, previousChanges: { defaultPackage: '0603' } },
        { defaultPackage: '1206' },
      ),
      'UPDATE_ROWS_APPROVED_LATER_CHANGED',
    ).toEqual([{ field: 'defaultPackage', from: '0603', to: '0805' }])
    // 关联字段记的是记录 ID、清空记的是空串、有效物料是布尔值：按存的值给，叫法由页面换
    expect(
      changeRequestFieldRows(
        {
          requestType: 'update',
          status: 'approved',
          proposedChanges: { categoryNode: '', manufacturerRef: 'mfr-1', isActive: false },
          previousChanges: { categoryNode: 'cat-1', manufacturerRef: '', isActive: true },
        },
        null,
      ),
      'UPDATE_ROWS_APPROVED_RELATIONS',
    ).toEqual([
      { field: 'categoryNode', from: 'cat-1', to: '' },
      { field: 'manufacturerRef', from: '', to: 'mfr-1' },
      { field: 'isActive', from: true, to: false },
    ])
    // 这一条申请没有记改之前的值（这一版之前通过的申请）、记下的不是对象、记下的里面没有这个字段：都只显示拟改为
    const withoutPrevious = [
      ['LEGACY', undefined],
      ['NOT_AN_OBJECT', '[1, 2]'],
      ['MISSING_FIELD', { category: '电阻' }],
    ] as const
    for (const [label, previousChanges] of withoutPrevious) {
      expect(
        changeRequestFieldRows({ requestType: 'update', status: 'approved', proposedChanges: { defaultPackage: '0805' }, previousChanges }, { defaultPackage: '0805' }),
        `UPDATE_ROWS_APPROVED_WITHOUT_PREVIOUS_${label}`,
      ).toEqual([{ field: 'defaultPackage', from: undefined, to: '0805' }])
    }
    // 驳回的申请物料没有动：只显示拟改为，不看物料此刻的值
    expect(
      changeRequestFieldRows(
        { requestType: 'update', status: 'rejected', proposedChanges: { defaultPackage: '0805' }, previousChanges: { defaultPackage: '0603' } },
        { defaultPackage: '0603' },
      ),
      'UPDATE_ROWS_REJECTED',
    ).toEqual([{ field: 'defaultPackage', from: undefined, to: '0805' }])
    expect(
      changeRequestFieldRows(
        { requestType: 'deprecate', status: 'approved', proposedChanges: {}, previousChanges: { isActive: true, lifecycleStatus: 'trial' } },
        { isActive: false, lifecycleStatus: 'eol' },
      ),
      'DEPRECATE_ROWS_APPROVED',
    ).toEqual([
      { field: 'isActive', from: true, to: false },
      { field: 'lifecycleStatus', from: 'trial', to: 'eol' },
    ])
    expect(
      changeRequestFieldRows({ requestType: 'deprecate', status: 'approved', proposedChanges: {} }, { isActive: false, lifecycleStatus: 'eol' }),
      'DEPRECATE_ROWS_DECIDED',
    ).toEqual([
      { field: 'isActive', from: undefined, to: false },
      { field: 'lifecycleStatus', from: undefined, to: 'eol' },
    ])
    expect(
      changeRequestFieldRows({ requestType: 'deprecate', status: 'rejected', proposedChanges: {} }, { isActive: true, lifecycleStatus: 'active' }),
      'DEPRECATE_ROWS_REJECTED',
    ).toEqual([
      { field: 'isActive', from: undefined, to: false },
      { field: 'lifecycleStatus', from: undefined, to: 'eol' },
    ])
    // 新建申请只有拟改为；合并申请没有逐字段的变化
    expect(
      changeRequestFieldRows({ requestType: 'create', status: 'approved', proposedChanges: { materialCode: 'X' }, previousChanges: { materialCode: 'Y' } }, null),
      'CREATE_ROWS_NEVER_HAVE_PREVIOUS',
    ).toEqual([{ field: 'materialCode', from: undefined, to: 'X' }])
    expect(changeRequestFieldRows({ requestType: 'merge', status: 'approved', proposedChanges: {} }, null), 'MERGE_ROWS_DECIDED').toEqual([])
  }, 60_000)

  it('审批通过时记下改之前的值：申请上与审批的审计里都有，以审批那一刻的值为准；驳回、新建、合并与批不掉的申请不记', async () => {
    const changeMaterial = (id: string, data: Record<string, unknown>) =>
      payload.update({ collection: 'materials', id, data, overrideAccess: true })
    const rowsOf = async (id: string) => changeRequestFieldRows(await requestById(id), (await materialById(String((await requestById(id)).targetMaterial))) as unknown as Record<string, unknown>)

    // 修改申请：文字、清空的文字、两个关联（一个改、一个清空）、生命周期、有效物料，逐字段都记下改之前的值。
    // 口径与拟变更内容相同：文字去首尾空白、关联给记录 ID、清空的是空串、有效物料是布尔值
    const category = await payload.create({
      collection: 'material-categories',
      data: { code: code('CAT9'), name: `${marker} 三极管`, parameterTemplate: [] },
      overrideAccess: true,
    })
    track.categories.push(String(category.id))
    const manufacturer = await payload.create({
      collection: 'manufacturers',
      data: { code: code('MFR9'), name: `${marker} MFR9`, aliases: [], tier: 'standard' },
      overrideAccess: true,
    })
    track.manufacturers.push(String(manufacturer.id))
    const full = await makeMaterial('PREV1', { categoryNode: String(category.id), manufacturerRef: String(manufacturer.id) })
    const fullId = String(full.id)
    const fullReq = await submit({
      requestType: 'update',
      targetMaterialId: fullId,
      proposedChanges: { defaultPackage: ' 0805 ', category: '', categoryNode: '', manufacturerRef: '', lifecycleStatus: 'trial', isActive: false },
      reason: '逐字段都改一遍',
    })
    expect(await previousOf(String(fullReq.id)), 'PENDING_HAS_NO_PREVIOUS').toBeNull()
    expect(await rowsOf(String(fullReq.id)), 'PENDING_ROWS_USE_LIVE_VALUES').toEqual([
      { field: 'category', from: '电阻', to: '' },
      { field: 'categoryNode', from: String(category.id), to: '' },
      { field: 'manufacturerRef', from: String(manufacturer.id), to: '' },
      { field: 'defaultPackage', from: '0603', to: '0805' },
      { field: 'lifecycleStatus', from: 'active', to: 'trial' },
      { field: 'isActive', from: true, to: false },
    ])
    await decide(String(fullReq.id), 'approve', engineerB, '改得对')
    const fullPrevious = {
      defaultPackage: '0603',
      category: '电阻',
      categoryNode: String(category.id),
      manufacturerRef: String(manufacturer.id),
      lifecycleStatus: 'active',
      isActive: true,
    }
    expect(await previousOf(String(fullReq.id)), 'UPDATE_PREVIOUS').toEqual(fullPrevious)
    expect(await materialById(fullId), 'UPDATE_APPLIED').toMatchObject({
      defaultPackage: '0805',
      category: '',
      categoryNode: null,
      manufacturerRef: null,
      lifecycleStatus: 'trial',
      isActive: false,
    })
    expect(await rowsOf(String(fullReq.id)), 'UPDATE_ROWS').toEqual([
      { field: 'category', from: '电阻', to: '' },
      { field: 'categoryNode', from: String(category.id), to: '' },
      { field: 'manufacturerRef', from: String(manufacturer.id), to: '' },
      { field: 'defaultPackage', from: '0603', to: '0805' },
      { field: 'lifecycleStatus', from: 'active', to: 'trial' },
      { field: 'isActive', from: true, to: false },
    ])
    // 审批的审计：变更前 / 变更后成对，说的是动了哪一条物料的哪些字段；新建申请的那一条审计（提交时写的）没有变更前
    const fullAudits = await getDbPool().query<{ action: string; before_data: unknown }>(
      'SELECT action, before_data FROM audit_logs WHERE target_id = $1 ORDER BY created_at',
      [String(fullReq.id)],
    )
    expect(fullAudits.rows.map((row) => [row.action, row.before_data === null]), 'UPDATE_AUDITS').toEqual([
      ['create_material_change_request', true],
      ['approve_material_change_request', false],
    ])
    expect(await decisionAuditOf(String(fullReq.id)), 'UPDATE_AUDIT').toEqual({
      action: 'approve_material_change_request',
      before_data: { requestType: 'update', status: 'pending', materialId: fullId, changes: fullPrevious },
      after_data: {
        requestType: 'update',
        status: 'approved',
        appliedMaterialId: fullId,
        decisionNote: '改得对',
        materialId: fullId,
        changes: { category: '', categoryNode: '', manufacturerRef: '', defaultPackage: '0805', lifecycleStatus: 'trial', isActive: false },
      },
    })

    // 提交之后有人不经申请直接改了物料：记的是审批那一刻真正被改掉的那一份值，不是提交时的；
    // 待审批期间列表上的「当前值」跟着物料走
    const drifted = await makeMaterial('PREV2')
    const driftReq = await submit({ requestType: 'update', targetMaterialId: String(drifted.id), proposedChanges: { defaultPackage: '0805' }, reason: '封装写错了' })
    await changeMaterial(String(drifted.id), { defaultPackage: ' 1206 ', category: '电容' })
    expect(await rowsOf(String(driftReq.id)), 'DRIFT_PENDING_ROWS').toEqual([{ field: 'defaultPackage', from: '1206', to: '0805' }])
    await decide(String(driftReq.id), 'approve', engineerB)
    expect(await previousOf(String(driftReq.id)), 'DRIFT_PREVIOUS').toEqual({ defaultPackage: '1206' })
    expect(await materialById(String(drifted.id)), 'DRIFT_APPLIED').toMatchObject({ defaultPackage: '0805', category: '电容' })
    expect(await rowsOf(String(driftReq.id)), 'DRIFT_ROWS').toEqual([{ field: 'defaultPackage', from: '1206', to: '0805' }])
    expect(await decisionAuditOf(String(driftReq.id)), 'DRIFT_AUDIT').toMatchObject({
      before_data: { requestType: 'update', status: 'pending', materialId: String(drifted.id), changes: { defaultPackage: '1206' } },
      after_data: { materialId: String(drifted.id), changes: { defaultPackage: '0805' } },
    })
    // 不在申请里的字段（上一步顺手改的类别）不进「改之前的值」
    expect(Object.keys((await decisionAuditOf(String(driftReq.id)))?.before_data?.changes as object), 'DRIFT_ONLY_REQUESTED_FIELDS').toEqual(['defaultPackage'])

    // 提交之后物料已经被改成拟改为的值：通过时改之前的值与拟改为相同，如实记下（列表显示成「0805 → 0805」）
    const caughtUp = await makeMaterial('PREV3')
    const caughtUpReq = await submit({ requestType: 'update', targetMaterialId: String(caughtUp.id), proposedChanges: { defaultPackage: '0805' }, reason: '封装写错了' })
    await changeMaterial(String(caughtUp.id), { defaultPackage: '0805' })
    await decide(String(caughtUpReq.id), 'approve', engineerB)
    expect(await previousOf(String(caughtUpReq.id)), 'CAUGHT_UP_PREVIOUS').toEqual({ defaultPackage: '0805' })
    expect(await rowsOf(String(caughtUpReq.id)), 'CAUGHT_UP_ROWS').toEqual([{ field: 'defaultPackage', from: '0805', to: '0805' }])

    // 停用申请：固定的两项；停用之前物料是什么状态就记什么状态
    const going = await makeMaterial('PREV4', { lifecycleStatus: 'trial' })
    const deprecateReq = await submit({ requestType: 'deprecate', targetMaterialId: String(going.id), proposedChanges: {}, reason: '这个料不用了' })
    await decide(String(deprecateReq.id), 'approve', engineerB)
    expect(await previousOf(String(deprecateReq.id)), 'DEPRECATE_PREVIOUS').toEqual({ isActive: true, lifecycleStatus: 'trial' })
    expect(await rowsOf(String(deprecateReq.id)), 'DEPRECATE_ROWS').toEqual([
      { field: 'isActive', from: true, to: false },
      { field: 'lifecycleStatus', from: 'trial', to: 'eol' },
    ])
    expect(await decisionAuditOf(String(deprecateReq.id)), 'DEPRECATE_AUDIT').toEqual({
      action: 'approve_material_change_request',
      before_data: { requestType: 'deprecate', status: 'pending', materialId: String(going.id), changes: { isActive: true, lifecycleStatus: 'trial' } },
      after_data: {
        requestType: 'deprecate',
        status: 'approved',
        appliedMaterialId: String(going.id),
        decisionNote: '',
        materialId: String(going.id),
        changes: { isActive: false, lifecycleStatus: 'eol' },
      },
    })

    // 新建申请：没有「之前」可记——申请上不写；审计里前后指的都是新建成的那一条物料，
    // 变更前没有字段的旧值（这一条物料审批之前还不存在），变更后的值取建成之后的
    const createReq = await submit({ requestType: 'create', proposedChanges: { materialCode: code('PREVNEW'), normalizedName: `${marker} 新建的` }, reason: '新物料' })
    await decide(String(createReq.id), 'approve', engineerB)
    const createdId = String((await requestById(String(createReq.id))).targetMaterial)
    expect(await previousOf(String(createReq.id)), 'CREATE_NO_PREVIOUS').toBeNull()
    expect(await decisionAuditOf(String(createReq.id)), 'CREATE_AUDIT').toEqual({
      action: 'approve_material_change_request',
      before_data: { requestType: 'create', status: 'pending', materialId: createdId, changes: null },
      after_data: {
        requestType: 'create',
        status: 'approved',
        appliedMaterialId: createdId,
        decisionNote: '',
        materialId: createdId,
        changes: { materialCode: code('PREVNEW'), normalizedName: `${marker} 新建的` },
      },
    })

    // 合并申请：申请上不写逐字段的旧值（页面上另行说明合并之后会发生什么）；
    // 审计里说的是被并掉的那条重复物料（它被停用），另带并过去了多少别名与参数
    const primary = await makeMaterial('PREV5')
    const duplicate = await makeMaterial('PREV6')
    const mergeReq = await submit({
      requestType: 'merge',
      targetMaterialId: String(primary.id),
      duplicateMaterialId: String(duplicate.id),
      proposedChanges: {},
      reason: '同一个料录了两遍',
    })
    await decide(String(mergeReq.id), 'approve', engineerB)
    expect(await previousOf(String(mergeReq.id)), 'MERGE_NO_PREVIOUS').toBeNull()
    expect(await decisionAuditOf(String(mergeReq.id)), 'MERGE_AUDIT').toEqual({
      action: 'approve_material_change_request',
      before_data: { requestType: 'merge', status: 'pending', materialId: String(duplicate.id), changes: { isActive: true, lifecycleStatus: 'active' } },
      after_data: {
        requestType: 'merge',
        status: 'approved',
        appliedMaterialId: String(primary.id),
        decisionNote: '',
        materialId: String(duplicate.id),
        changes: { isActive: false, lifecycleStatus: 'eol' },
        merge: { duplicateId: String(duplicate.id), copiedAliases: 2, copiedParameters: 0 },
      },
    })
    expect(await materialById(String(duplicate.id)), 'MERGE_APPLIED').toMatchObject({ isActive: false, lifecycleStatus: 'eol' })

    // 驳回：物料没有动，申请上不记；审计只有申请自己的状态变化（没有变更前，变更后也不带物料与字段）
    const kept = await makeMaterial('PREV7')
    const rejectReq = await submit({ requestType: 'update', targetMaterialId: String(kept.id), proposedChanges: { defaultPackage: '0805' }, reason: '封装写错了' })
    await decide(String(rejectReq.id), 'reject', engineerB, '不改')
    expect(await previousOf(String(rejectReq.id)), 'REJECT_NO_PREVIOUS').toBeNull()
    expect(await decisionAuditOf(String(rejectReq.id)), 'REJECT_AUDIT').toEqual({
      action: 'reject_material_change_request',
      before_data: null,
      after_data: { requestType: 'update', status: 'rejected', appliedMaterialId: String(kept.id), decisionNote: '不改' },
    })
    expect((await materialById(String(kept.id))).defaultPackage, 'REJECT_LEAVES_MATERIAL').toBe('0603')

    // 批不掉的申请（目标物料在提交之后被删掉）：审批被拒绝、事务回滚，申请上什么都没记，也没有审批审计
    const orphan = await makeMaterial('PREV8')
    const orphanReq = await submit({ requestType: 'update', targetMaterialId: String(orphan.id), proposedChanges: { defaultPackage: '0805' }, reason: '封装写错了' })
    await payload.delete({ collection: 'materials', id: String(orphan.id), overrideAccess: true })
    await expect(decide(String(orphanReq.id), 'approve', engineerB), 'ORPHAN_APPROVE_REFUSED').rejects.toMatchObject({ status: 422 })
    expect(await previousOf(String(orphanReq.id)), 'REFUSED_APPROVAL_WRITES_NOTHING').toBeNull()
    expect((await decisionAuditOf(String(orphanReq.id)))?.action, 'REFUSED_APPROVAL_HAS_NO_AUDIT').toBe('create_material_change_request')
  }, 60_000)
})
