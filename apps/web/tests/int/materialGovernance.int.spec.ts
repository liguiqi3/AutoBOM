import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import {
  countDuplicateMaterialClusters,
  createMaterialChangeRequest,
  decideMaterialChangeRequest,
  detectDuplicateMaterials,
  listCategoryTree,
  loadMaterialQualityReport,
  mergeDuplicateMaterials,
} from '@/modules/materials'
import { roleId } from '../helpers/roles'
import { settle } from '../helpers/settle'

// N7-01 & N7-02 物料主数据治理集成测试：
//   - N7-01：类目树创建、参数模板继承、循环引用拦截、制造商主数据与删除守卫
//   - N7-02：基于类目模板的完整度评分与缺失字段清单、重复物料检测、事务内非破坏性合并（别名/参数迁移 + 停用重复物料 + 审计）、
//            主数据变更申请（create / update / deprecate / merge）与防自审隔离
describe('N7-01 / N7-02：物料类目树、制造商主数据与数据质量治理', () => {
  const marker = `mgov-${randomBytes(4).toString('hex')}`
  const created = {
    users: [] as string[],
    categories: [] as string[],
    manufacturers: [] as string[],
    materials: [] as string[],
    changeRequests: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let adminUser: Record<string, unknown>
  let engineerA: Record<string, unknown>
  let engineerB: Record<string, unknown>
  let plainUser: Record<string, unknown>

  const loadActor = async (id: string) =>
    (await payload.findByID({ collection: 'users', id, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

  beforeAll(async () => {
    payload = await getPayloadClient()
    const makeUser = async (tag: string, roleCode: 'admin' | 'engineer' | 'user') => {
      const email = `${marker}-${tag}@autobom.test`
      const u = await payload.create({
        collection: 'users',
        data: {
          email,
          username: `${marker}_${tag}`,
          password: 'TestPassword123!',
          role: await roleId(payload, roleCode),
          status: 'active',
          _verified: true,
        },
        overrideAccess: true,
      })
      created.users.push(String(u.id))
      return loadActor(String(u.id))
    }
    adminUser = await makeUser('admin', 'admin')
    engineerA = await makeUser('engA', 'engineer')
    engineerB = await makeUser('engB', 'engineer')
    plainUser = await makeUser('plain', 'user')
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    const allMatIds = [...created.materials]
    const extraMats = await pool.query<{ id: string }>(`SELECT id FROM materials WHERE material_code LIKE $1`, [`${marker}-%`])
    for (const r of extraMats.rows) allMatIds.push(r.id)
    if (created.changeRequests.length > 0) {
      await pool.query('DELETE FROM material_change_requests WHERE id = ANY($1::uuid[])', [created.changeRequests])
    }
    if (allMatIds.length > 0) {
      await pool.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [allMatIds])
      await pool.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [allMatIds])
      await pool.query('DELETE FROM material_change_requests WHERE target_material_id = ANY($1::uuid[]) OR duplicate_material_id = ANY($1::uuid[])', [allMatIds])
      await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [allMatIds])
    }
    if (created.categories.length > 0) {
      await pool.query('UPDATE material_categories SET parent_id = NULL WHERE id = ANY($1::uuid[])', [created.categories])
      await pool.query('DELETE FROM material_categories WHERE id = ANY($1::uuid[])', [created.categories])
    }
    if (created.manufacturers.length > 0) {
      await pool.query('DELETE FROM manufacturers WHERE id = ANY($1::uuid[])', [created.manufacturers])
    }
    if (created.users.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [created.users])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
    }
  })

  it('N7-01：类目树继承参数模板、循环引用拦截与制造商主数据删除守卫', async () => {
    const rootCat = await payload.create({
      collection: 'material-categories',
      data: {
        code: `${marker}-PASSIVE`,
        name: `${marker}-被动器件`,
        parameterTemplate: [{ key: 'package', label: '封装', dataType: 'string', required: true }],
      },
      overrideAccess: true,
    })
    created.categories.push(String(rootCat.id))

    const childCat = await payload.create({
      collection: 'material-categories',
      data: {
        code: `${marker}-RES`,
        name: `${marker}-电阻`,
        parent: rootCat.id,
        parameterTemplate: [{ key: 'resistance', label: '阻值', dataType: 'number', unit: 'Ω', required: true }],
      },
      overrideAccess: true,
    })
    created.categories.push(String(childCat.id))

    // 禁止成环：把父类目的 parent 指向子类目必须 422
    await expect(
      payload.update({
        collection: 'material-categories',
        id: rootCat.id,
        data: { parent: childCat.id },
        overrideAccess: true,
      }),
    ).rejects.toThrow(/循环/)
    // 原因按后台界面的语言取词（2026-12-11 之前是写死的中文）：钩子从请求上下文里读语言，没有时按中文
    await expect(
      payload.update({
        collection: 'material-categories',
        id: rootCat.id,
        data: { parent: childCat.id },
        overrideAccess: true,
        req: { i18n: { language: 'en', t: (key: string) => key } } as never,
      }),
    ).rejects.toMatchObject({
      status: 422,
      message: 'The parent category cannot point to itself or to one of its descendants (that would form a cycle).',
    })

    // 有效参数模板自动继承父类目
    const tree = await listCategoryTree(payload)
    const leaf = tree.find((c) => c.id === String(childCat.id))
    expect(leaf?.effectiveTemplate.map((s) => s.key)).toEqual(['package', 'resistance'])

    // 制造商主数据 + 引用后不可删除
    const mfr = await payload.create({
      collection: 'manufacturers',
      data: {
        code: `${marker}-YAGEO`,
        name: `${marker}-YAGEO`,
        aliases: ['国巨', 'Yageo Corp'],
        tier: 'preferred',
        country: 'CN',
      },
      overrideAccess: true,
    })
    created.manufacturers.push(String(mfr.id))

    const mat = await payload.create({
      collection: 'materials',
      data: {
        materialCode: `${marker}-MAT-1`,
        normalizedName: `${marker} 1K 贴片电阻`,
        category: `${marker}-电阻`,
        categoryNode: childCat.id,
        manufacturer: `${marker}-YAGEO`,
        manufacturerRef: mfr.id,
        manufacturerPN: `${marker}-PN-001`,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    created.materials.push(String(mat.id))

    // 被物料引用的类目与制造商不可删除
    await expect(payload.delete({ collection: 'material-categories', id: childCat.id, overrideAccess: true })).rejects.toThrow()
    await expect(payload.delete({ collection: 'manufacturers', id: mfr.id, overrideAccess: true })).rejects.toThrow()

    // 质量评分命中类目继承模板（缺 package 与 resistance 两项参数）
    const report = await loadMaterialQualityReport(payload, { category: `${marker}-电阻`, limit: 20 })
    const item = report.items.find((i) => i.id === String(mat.id))
    expect(item).toBeDefined()
    expect(item?.score).toBe(60)
    expect(item?.missingFields.map((f) => f.field)).toEqual(['param:package', 'param:resistance'])
  })

  it('N7-02：重复物料检测与事务内非破坏性合并（别名/参数迁移、原记录停用保留追溯）', async () => {
    const sharedPn = `${marker}-DUP-10K`
    const primary = await payload.create({
      collection: 'materials',
      data: {
        materialCode: `${marker}-PRIM`,
        normalizedName: `${marker} 主物料 10K`,
        category: '电阻',
        manufacturer: 'YAGEO',
        manufacturerPN: sharedPn,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    const duplicate = await payload.create({
      collection: 'materials',
      data: {
        materialCode: `${marker}-DUP`,
        normalizedName: `${marker} 重复物料 10K`,
        category: '电阻',
        manufacturer: 'YAGEO',
        manufacturerPN: ` ${sharedPn.toLowerCase()} `,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    created.materials.push(String(primary.id), String(duplicate.id))

    await payload.create({
      collection: 'material-parameters',
      data: { material: duplicate.id, category: '电阻', package: '0603', resistance: '10k' },
      overrideAccess: true,
    })

    // 检测到重复簇
    const clusters = await detectDuplicateMaterials({ limit: 20, query: sharedPn })
    const found = clusters.find((c) => c.members.some((m) => m.id === String(primary.id)))
    expect(found).toBeDefined()
    expect(found?.members.map((m) => m.id)).toContain(String(duplicate.id))

    // 普通用户无 materials.write，403
    await expect(
      mergeDuplicateMaterials(payload, { primaryId: String(primary.id), duplicateId: String(duplicate.id), user: plainUser as never }),
    ).rejects.toMatchObject({ status: 403 })

    // 工程师合并：重复物料编码迁为别名、缺失参数迁移、重复物料停用但不物理删除
    const merged = await mergeDuplicateMaterials(payload, {
      primaryId: String(primary.id),
      duplicateId: String(duplicate.id),
      reason: '同 PN 去重',
      user: engineerA as never,
    })
    expect(merged.copiedAliases).toBeGreaterThanOrEqual(1)
    expect(merged.copiedParameters).toBe(1)

    const dupAfter = await payload.findByID({ collection: 'materials', id: duplicate.id, depth: 0, overrideAccess: true })
    expect(dupAfter.isActive).toBe(false)
    expect(dupAfter.lifecycleStatus).toBe('eol')

    const aliasesAfter = await payload.find({
      collection: 'material-aliases',
      where: { material: { equals: primary.id } },
      limit: 20,
      overrideAccess: true,
    })
    expect(aliasesAfter.docs.map((a) => a.aliasValue)).toContain(`${marker}-DUP`)
  })

  it('N7-02：重复簇的总数与检索（汇总卡片上的数字是全量，列表只列最大的若干簇）', async () => {
    const make = async (suffix: string, pn: string) => {
      const doc = await payload.create({
        collection: 'materials',
        data: {
          materialCode: `${marker}-CNT-${suffix}`,
          normalizedName: `${marker} 计数 ${suffix}`,
          category: '电阻',
          manufacturer: 'YAGEO',
          manufacturerPN: pn,
          defaultPackage: '0603',
          lifecycleStatus: 'active',
          isActive: true,
        },
        overrideAccess: true,
      })
      created.materials.push(String(doc.id))
      return doc
    }
    // 两对重复料（其中一对的料号只是大小写与空格不同）与一条单独的料
    const pair1 = `${marker}-CNT-PAIR1`
    const pair2 = `${marker}-CNT-PAIR2`
    await make('A1', pair1)
    await make('A2', ` ${pair1.toLowerCase()} `)
    await make('B1', pair2)
    await make('B2', pair2)
    await make('SOLO', `${marker}-CNT-SOLO`)

    // 按这段前缀检索：两簇（单独的料不算簇）；与「把列表放大到上限」时的条数一致
    const query = `${marker}-CNT`
    expect(await countDuplicateMaterialClusters({ query }), 'COUNT_SEARCH').toBe(2)
    expect((await detectDuplicateMaterials({ limit: 100, query })).length, 'COUNT_MATCHES_LIST').toBe(2)
    expect(await countDuplicateMaterialClusters({ query: `${marker}-CNT-SOLO` }), 'COUNT_LONE').toBe(0)
    // 不检索时是全库的簇数，不少于这两簇
    expect(await countDuplicateMaterialClusters(), 'COUNT_ALL').toBeGreaterThanOrEqual(2)
    // 检索词里的 % 是要找的字，不当通配符用
    expect(await countDuplicateMaterialClusters({ query: `%${marker}-CNT` }), 'COUNT_PERCENT_NOT_WILDCARD').toBe(0)
  })

  it('N7-02：主数据变更申请与审批（普通用户可提交、非管理员不可自审、通过后事务生效、驳回必填原因）', async () => {
    // 工程师 A 提交新建物料申请
    const createReq = await createMaterialChangeRequest(payload, {
      requestType: 'create',
      proposedChanges: {
        materialCode: `${marker}-NEW-1`,
        normalizedName: `${marker} 审批新建电容`,
        category: '电容',
        manufacturer: 'MURATA',
        manufacturerPN: `${marker}-GRM188`,
        defaultPackage: '0603',
      },
      reason: '新项目引入车规电容',
      user: engineerA as never,
    })
    created.changeRequests.push(String(createReq.id))
    expect(createReq.status).toBe('pending')

    // 工程师 A 不能审批自己的申请（403）。先把结果接住再判断：「本该被拒绝、结果正常返回」时 rejects 断言的失败信息里不带说明
    const own = await settle(
      decideMaterialChangeRequest(payload, { id: String(createReq.id), action: 'approve', user: engineerA as never }),
    )
    expect(own, 'OWN_REQUEST_REFUSED').toMatchObject({ settled: 'rejected' })
    expect(own.error, 'OWN_REQUEST_REFUSED').toMatchObject({ status: 403 })

    // 普通用户无 materials.write 不能审批（403）
    await expect(
      decideMaterialChangeRequest(payload, { id: String(createReq.id), action: 'approve', user: plainUser as never }),
    ).rejects.toMatchObject({ status: 403 })

    // 工程师 B 审批通过 → 事务内创建物料
    const approved = await decideMaterialChangeRequest(payload, {
      id: String(createReq.id),
      action: 'approve',
      note: '规格核对无误',
      user: engineerB as never,
    })
    expect(approved.request.status).toBe('approved')
    expect(approved.appliedMaterialId).toBeTruthy()
    created.materials.push(String(approved.appliedMaterialId))

    const createdMat = await payload.findByID({ collection: 'materials', id: String(approved.appliedMaterialId), overrideAccess: true })
    expect(createdMat.materialCode).toBe(`${marker}-NEW-1`)

    // 普通用户提交修改申请 → 驳回缺少原因 422 → 带原因驳回成功且物料未变
    const updReq = await createMaterialChangeRequest(payload, {
      requestType: 'update',
      targetMaterialId: String(approved.appliedMaterialId),
      proposedChanges: { defaultPackage: '0805' },
      reason: '怀疑封装写错',
      user: plainUser as never,
    })
    created.changeRequests.push(String(updReq.id))

    await expect(
      decideMaterialChangeRequest(payload, { id: String(updReq.id), action: 'reject', note: '', user: adminUser as never }),
    ).rejects.toMatchObject({ status: 422 })

    const rejected = await decideMaterialChangeRequest(payload, {
      id: String(updReq.id),
      action: 'reject',
      note: '规格书确认确为 0603',
      user: adminUser as never,
    })
    expect(rejected.request.status).toBe('rejected')
    const afterReject = await payload.findByID({ collection: 'materials', id: String(approved.appliedMaterialId), overrideAccess: true })
    expect(afterReject.defaultPackage).toBe('0603')
  })
})
