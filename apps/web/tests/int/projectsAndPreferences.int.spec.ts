// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { localizeApiMessage } from '@/i18n/apiMessages'
import { resolveExportTemplateForBom } from '@/modules/bom'
import {
  createProject,
  deleteProject,
  getCustomerPreferences,
  getProject,
  listCustomerPreferences,
  listProjects,
  updateCustomerPreferences,
  updateProject,
} from '@/modules/customers'
import { resolveMatchingProfileForBom, runMatchingForBomFile } from '@/modules/matching'
import { loadReviewQueue, triageReview } from '@/modules/review'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'

type Account = User & { collection: 'users' }

// 蓝图阶段 5 第一轮（N5-01 项目与客户偏好），真实数据库、空库自给自足：
// 覆盖项目 CRUD、同客户编码唯一、改名同步 BOM、删除依赖守卫、客户范围与权限、
// 客户偏好校验、导出模板与匹配方案解析优先级、品牌偏好与严格料号策略真实匹配生效、
// 以及复核分诊归属项目与复核队列按项目筛选统计
describe('项目与客户偏好（N5-01）', () => {
  let payload: Payload
  const marker = `int-prj-${Date.now().toString(36)}`
  const ids = {
    customerA: '',
    customerB: '',
    scopedWriteRole: '',
    readonlyRole: '',
    stored: '',
    bom1: '',
    bom2: '',
    exportPref: '',
    exportDefault: '',
    exportOther: '',
    exportArchived: '',
    matchingPref: '',
    matchingDefault: '',
    matchingOther: '',
    matchingArchived: '',
    ruleVersion: '',
    matA: '',
    matB: '',
  }
  const userIds: string[] = []
  const projectIds: string[] = []
  const bomIds: string[] = []
  const runIds: string[] = []
  const accounts = {} as Record<'admin' | 'scopedWriter' | 'readonly', Account>

  const status = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'ok'
    } catch (error) {
      return (error as { status?: number }).status ?? String(error)
    }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customerA = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.customerB = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)

    ids.scopedWriteRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: {
            name: `客户范围写 ${marker}`,
            code: `prj-scoped-w-${marker}`,
            permissions: ['customers.read', 'customers.write', 'bom.read', 'review.triage'],
            dataScope: 'customers',
            isSystem: false,
            status: 'active',
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.readonlyRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: {
            name: `客户只读 ${marker}`,
            code: `prj-ro-${marker}`,
            permissions: ['customers.read'],
            dataScope: 'all',
            isSystem: false,
            status: 'active',
          },
          overrideAccess: true,
        })
      ).id,
    )

    const makeAccount = async (key: 'admin' | 'scopedWriter' | 'readonly', role: string, customers: string[]) => {
      const created = await payload.create({
        collection: 'users',
        data: {
          email: `${marker}-${key}@autobom.test`,
          username: `${marker}-${key}`,
          password: 'TestPassword123!',
          role,
          status: 'active',
          _verified: true,
          accessibleCustomers: customers,
        },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      accounts[key] = { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
    }
    await makeAccount('admin', await roleId(payload, 'admin'), [ids.customerA, ids.customerB])
    await makeAccount('scopedWriter', ids.scopedWriteRole, [ids.customerA])
    await makeAccount('readonly', ids.readonlyRole, [ids.customerA])

    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: {
            storageKey: `bom/${marker}.xlsx`,
            filename: `${marker}.xlsx`,
            originalFilename: `${marker}.xlsx`,
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            size: 128,
            sha256: `${marker}-sha`.padEnd(64, '0'),
            bucket: 'autobom',
            sourceType: 'bom',
          },
          overrideAccess: true,
        })
      ).id,
    )

    const minimalSheet = [
      {
        name: 'BOM',
        mode: 'rows',
        columns: [{ key: 'rowNo', header: '行号', source: { kind: 'row', field: 'rowNo' } }],
      },
    ]
    const makeTpl = async (name: string, customer: string | null, opts: { isDefault?: boolean; status?: 'active' | 'archived' } = {}) =>
      String(
        (
          await payload.create({
            collection: 'bom-export-templates',
            data: {
              name,
              code: `${marker}-${name}`.toLowerCase(),
              customer: customer || undefined,
              status: opts.status ?? 'active',
              isDefault: Boolean(opts.isDefault),
              fileNamePattern: '{bom}.xlsx',
              includeLegacySheet: false,
              includeReviewSheet: false,
              sheets: minimalSheet,
            } as never,
            overrideAccess: true,
          })
        ).id,
      )
    ids.exportPref = await makeTpl('exp-pref', ids.customerA)
    ids.exportDefault = await makeTpl('exp-def', ids.customerA, { isDefault: true })
    ids.exportOther = await makeTpl('exp-other', ids.customerB)
    ids.exportArchived = await makeTpl('exp-arch', ids.customerA, { status: 'archived' })

    const makeMp = async (name: string, customer: string | null, opts: { isDefault?: boolean; status?: 'active' | 'archived'; policy?: Record<string, unknown> } = {}) =>
      String(
        (
          await payload.create({
            collection: 'matching-profiles',
            data: {
              name,
              code: `${marker}-${name}`.toLowerCase(),
              customer: customer || undefined,
              status: opts.status ?? 'active',
              isDefault: Boolean(opts.isDefault),
              policy: opts.policy ?? { version: 1, candidateLimit: 4 },
            } as never,
            overrideAccess: true,
          })
        ).id,
      )
    ids.matchingPref = await makeMp('mp-pref', ids.customerA, { policy: { version: 1, candidateLimit: 6 } })
    ids.matchingDefault = await makeMp('mp-def', ids.customerA, { isDefault: true, policy: { version: 1, candidateLimit: 3 } })
    ids.matchingOther = await makeMp('mp-other', ids.customerB)
    ids.matchingArchived = await makeMp('mp-arch', ids.customerA, { status: 'archived' })

    // 物料与已发布规则版本（验证客户优选品牌 + 严格原厂料号真实匹配生效；用独特的容值/耐压组合避免和存量物料撞车）
    ids.matA = String(
      (
        await payload.create({
          collection: 'materials',
          data: {
            materialCode: `${marker}-M-A`,
            normalizedName: `贴片电容 473nF 73V 0603 ${marker}`,
            manufacturer: 'YAGEO',
            manufacturerPN: `${marker}-PN-A`,
            category: '电容',
            defaultPackage: '0603',
            lifecycleStatus: 'active',
            isActive: true,
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.matB = String(
      (
        await payload.create({
          collection: 'materials',
          data: {
            materialCode: `${marker}-M-B`,
            normalizedName: `贴片电容 473nF 73V 0603 ${marker}`,
            manufacturer: 'TDK',
            manufacturerPN: `${marker}-PN-B`,
            category: '电容',
            defaultPackage: '0603',
            lifecycleStatus: 'active',
            isActive: true,
          },
          overrideAccess: true,
        })
      ).id,
    )
    for (const matId of [ids.matA, ids.matB]) {
      await payload.create({
        collection: 'material-parameters',
        data: { material: matId, category: '电容', package: '0603', capacitance: '473nF', voltage: '73V' },
        overrideAccess: true,
      })
    }
    ids.ruleVersion = String(
      (
        await payload.create({
          collection: 'rule-versions',
          data: { versionCode: `${marker}-v1`, status: 'draft', hash: `${marker}-rv` },
          overrideAccess: true,
        })
      ).id,
    )
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.ruleVersion, name: `电容 ${marker}`, priority: 10, conditions: { keyword: '电容' }, outputs: { category: '电容' }, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'package-rules',
      data: { ruleVersion: ids.ruleVersion, normalizedPackage: '0603', aliases: [{ value: 'C0603' }], priority: 100, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.ruleVersion, name: `cap ${marker}`, targetField: '容值标准化', pattern: '(\\d+nF)', flags: 'i', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    // 发布但不让它成为运行采用的版本（本用例的匹配都显式传 ruleVersionId）
    await publishRuleVersionQuietly(payload, ids.ruleVersion)
  })

  afterAll(async () => {
    const pool = getDbPool()
    if (runIds.length > 0) {
      await pool.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [runIds])
      await pool.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runIds])
    }
    if (bomIds.length > 0) {
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [bomIds])
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomIds])
    }
    if (projectIds.length > 0) {
      await pool.query('DELETE FROM projects WHERE id = ANY($1::uuid[])', [projectIds])
    }
    for (const matId of [ids.matA, ids.matB].filter(Boolean)) {
      await pool.query('DELETE FROM material_parameters WHERE material_id = $1', [matId])
      await pool.query('DELETE FROM materials WHERE id = $1', [matId])
    }
    if (ids.ruleVersion) {
      await pool.query('DELETE FROM classification_rules WHERE rule_version_id = $1', [ids.ruleVersion])
      await pool.query('DELETE FROM package_rules WHERE rule_version_id = $1', [ids.ruleVersion])
      await pool.query('DELETE FROM regex_patterns WHERE rule_version_id = $1', [ids.ruleVersion])
      await pool.query('DELETE FROM rule_versions WHERE id = $1', [ids.ruleVersion])
    }
    for (const id of [ids.customerA, ids.customerB].filter(Boolean)) {
      await pool.query('UPDATE customers SET preferred_export_template_id = NULL, preferred_matching_profile_id = NULL WHERE id = $1', [id])
    }
    for (const tplId of [ids.exportPref, ids.exportDefault, ids.exportOther, ids.exportArchived].filter(Boolean)) {
      await pool.query('DELETE FROM bom_export_templates WHERE id = $1', [tplId])
    }
    for (const mpId of [ids.matchingPref, ids.matchingDefault, ids.matchingOther, ids.matchingArchived].filter(Boolean)) {
      await pool.query('DELETE FROM matching_profiles WHERE id = $1', [mpId])
    }
    if (ids.stored) await pool.query('DELETE FROM stored_files WHERE id = $1', [ids.stored])
    if (userIds.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [userIds])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    }
    for (const role of [ids.scopedWriteRole, ids.readonlyRole].filter(Boolean)) {
      await pool.query('DELETE FROM roles WHERE id = $1', [role])
    }
    for (const id of [ids.customerA, ids.customerB].filter(Boolean)) {
      await pool.query('DELETE FROM customers WHERE id = $1', [id])
    }
  })

  it('项目 CRUD、自动派生编码、同客户唯一（跨客户允许同名）与权限/范围守卫', async () => {
    expect(await status(() => listProjects(payload, null))).toBe(401)
    expect(await status(() => createProject(payload, accounts.readonly, { name: 'P1', customerId: ids.customerA }))).toBe(403)
    expect(await status(() => createProject(payload, accounts.scopedWriter, { name: 'P-other', customerId: ids.customerB }))).toBe(403)

    // 留空编码自动派生
    const p1 = await createProject(payload, accounts.scopedWriter, { name: 'Motor V2', customerId: ids.customerA })
    projectIds.push(p1.id)
    expect(p1.code).toBe('MOTOR-V2')
    expect(p1.status).toBe('active')

    // 同客户下不区分大小写重复编码被拒（422）
    expect(await status(() => createProject(payload, accounts.admin, { name: 'Motor V2 Dup', code: 'motor-v2', customerId: ids.customerA }))).toBe(422)
    // 重复编码的原因按后台界面的语言取词（2026-12-11 之前是写死的中文）：钩子从请求上下文里读语言，没有时按中文
    await expect(
      payload.create({
        collection: 'projects',
        data: { name: 'Motor V2 Dup', code: 'motor-v2', customer: ids.customerA, status: 'active', notes: '' },
        overrideAccess: true,
        req: { i18n: { language: 'en', t: (key: string) => key } } as never,
      }),
    ).rejects.toMatchObject({ status: 422, message: 'A project with the code "MOTOR-V2" already exists under this customer.' })

    // 不同客户允许使用同一编码
    const pOther = await createProject(payload, accounts.admin, { name: 'Motor V2 B', code: 'MOTOR-V2', customerId: ids.customerB })
    projectIds.push(pOther.id)
    expect(pOther.code).toBe('MOTOR-V2')

    // 范围受限账号看不到他客户的项目（list 过滤、get 返回 404、update/delete 403）
    const scopedList = await listProjects(payload, accounts.scopedWriter)
    expect(scopedList.some((p) => p.id === p1.id)).toBe(true)
    expect(scopedList.some((p) => p.id === pOther.id)).toBe(false)
    expect(await status(() => getProject(payload, pOther.id, accounts.scopedWriter))).toBe(404)
    expect(await status(() => updateProject(payload, pOther.id, accounts.scopedWriter, { name: 'hack' }))).toBe(403)
    expect(await status(() => deleteProject(payload, pOther.id, accounts.scopedWriter))).toBe(403)

    // 管理员读详情与删除空闲项目
    const detail = await getProject(payload, pOther.id, accounts.admin)
    expect(detail.id).toBe(pOther.id)
    await deleteProject(payload, pOther.id, accounts.admin)
    expect(await status(() => getProject(payload, pOther.id, accounts.admin))).toBe(404)
  })

  it('BOM 关联项目自动同步 projectName、项目改名同步 BOM、有 BOM 时拒绝删项目或换客户', async () => {
    const project = await createProject(payload, accounts.admin, { name: 'Drill Pro X1', code: 'DRILL-X1', customerId: ids.customerA })
    projectIds.push(project.id)
    const projectB = await createProject(payload, accounts.admin, { name: 'Other B', code: 'OTHER-B', customerId: ids.customerB })
    projectIds.push(projectB.id)

    // 跨客户建 BOM 关联项目 → 422
    expect(
      await status(() =>
        payload.create({
          collection: 'bom-files',
          data: {
            file: ids.stored,
            customer: ids.customerA,
            versionLabel: `${marker}-bad.xlsx`,
            hash: `${marker}-bad`,
            parseStatus: 'completed',
            rowCount: 1,
            project: projectB.id,
          },
          overrideAccess: true,
        }),
      ),
    ).toBe(422)

    // 正常创建自动同步 projectName
    const bom = await payload.create({
      collection: 'bom-files',
      data: {
        file: ids.stored,
        customer: ids.customerA,
        versionLabel: `${marker}-bom1.xlsx`,
        hash: `${marker}-bom1`,
        parseStatus: 'completed',
        rowCount: 1,
        project: project.id,
      },
      overrideAccess: true,
    })
    ids.bom1 = String(bom.id)
    bomIds.push(ids.bom1)
    expect(bom.projectName).toBe('Drill Pro X1')

    await payload.create({
      collection: 'bom-rows',
      data: { bomFile: ids.bom1, customer: ids.customerA, rowNo: 1, rawData: { a: 1 }, currentStatus: 'matched', description: 'R1' },
      overrideAccess: true,
    })

    // 对照 BOM：同客户、但不属于该项目，用来证明复核队列的 projectId 筛选真的过滤掉了同客户其他 BOM
    const bomUnlinked = await payload.create({
      collection: 'bom-files',
      data: {
        file: ids.stored,
        customer: ids.customerA,
        versionLabel: `${marker}-bom-unlinked.xlsx`,
        hash: `${marker}-bom-unlinked`,
        parseStatus: 'completed',
        rowCount: 1,
      },
      overrideAccess: true,
    })
    bomIds.push(String(bomUnlinked.id))
    await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomUnlinked.id, customer: ids.customerA, rowNo: 1, rawData: { a: 2 }, currentStatus: 'matched', description: 'R2' },
      overrideAccess: true,
    })

    // 有关联 BOM 时不能删除项目、也不能更换项目客户
    expect(await status(() => deleteProject(payload, project.id, accounts.admin))).toBe(422)
    expect(await status(() => updateProject(payload, project.id, accounts.admin, { customerId: ids.customerB }))).toBe(422)

    // 改名后 BOM 上的 projectName 同步更新
    const renamed = await updateProject(payload, project.id, accounts.admin, { name: 'Drill Pro X1 Rev2' })
    expect(renamed.bomCount).toBe(1)
    expect(renamed.openReviewCount).toBe(1)
    const refreshedBom = await payload.findByID({ collection: 'bom-files', id: ids.bom1, depth: 0, overrideAccess: true })
    expect(refreshedBom.projectName).toBe('Drill Pro X1 Rev2')

    // 复核队列按 projectId 精确筛选并带出 projectId
    const queue = await loadReviewQueue(accounts.scopedWriter, { projectId: project.id })
    expect(queue.items.map((item) => item.id)).toEqual([ids.bom1])
    expect(queue.items[0].projectId).toBe(project.id)
    expect(queue.items[0].projectName).toBe('Drill Pro X1 Rev2')

    // 分诊解绑项目 & 跨客户分诊拒绝
    expect(await status(() => triageReview(payload, { id: ids.bom1, user: accounts.admin, input: { projectId: projectB.id } }))).toBe(422)
    const unbound = await triageReview(payload, { id: ids.bom1, user: accounts.scopedWriter, input: { projectId: null } })
    expect(unbound.changed).toBe(true)
    expect(unbound.state.projectId).toBe('')
    expect(unbound.state.projectName).toBe('')

    // 解绑后可删除项目
    await deleteProject(payload, project.id, accounts.admin)
  })

  it('客户偏好读写、权限校验与跨客户/归档引用拒绝', async () => {
    expect(await status(() => listCustomerPreferences(payload, null))).toBe(401)
    expect(await status(() => updateCustomerPreferences(payload, ids.customerA, accounts.readonly, { reviewSlaHours: 24 }))).toBe(403)
    expect(await status(() => updateCustomerPreferences(payload, ids.customerB, accounts.scopedWriter, { reviewSlaHours: 24 }))).toBe(403)
    expect(await status(() => getCustomerPreferences(payload, ids.customerB, accounts.scopedWriter))).toBe(404)

    // 跨客户专属模板 / 已归档模板 / 跨客户匹配方案 / 已归档匹配方案 → 422
    expect(await status(() => updateCustomerPreferences(payload, ids.customerA, accounts.admin, { preferredExportTemplateId: ids.exportOther }))).toBe(422)
    expect(await status(() => updateCustomerPreferences(payload, ids.customerA, accounts.admin, { preferredExportTemplateId: ids.exportArchived }))).toBe(422)
    expect(await status(() => updateCustomerPreferences(payload, ids.customerA, accounts.admin, { preferredMatchingProfileId: ids.matchingOther }))).toBe(422)
    expect(await status(() => updateCustomerPreferences(payload, ids.customerA, accounts.admin, { preferredMatchingProfileId: ids.matchingArchived }))).toBe(422)

    // 拒绝原因按后台界面的语言取词（2026-12-11 之前是写死的中文）：钩子从请求上下文里读语言，没有时按中文
    const inEnglish = () => ({ i18n: { language: 'en', t: (key: string) => key } }) as never
    const setPreference = (req: never, data: Record<string, unknown>) =>
      payload.update({ collection: 'customers', id: ids.customerA, data: data as never, overrideAccess: true, req })
    await expect(setPreference(inEnglish(), { preferredExportTemplate: ids.exportOther })).rejects.toMatchObject({
      status: 422,
      message: 'Preferred export template belongs to another customer and cannot be set as a preference of this customer.',
    })
    await expect(setPreference(inEnglish(), { preferredMatchingProfile: ids.matchingArchived })).rejects.toMatchObject({
      status: 422,
      message: 'Preferred matching profile is archived and cannot be set as a customer preference.',
    })
    await expect(setPreference(inEnglish(), { preferredExportTemplate: 999999999 })).rejects.toMatchObject({
      status: 422,
      message: 'Preferred export template does not exist.',
    })
    // 没有请求语言时是中文；经应用自己的路由时由路由那一层按请求的语言查表（i18n/apiMessages.ts）
    await expect(setPreference(undefined as never, { preferredMatchingProfile: ids.matchingArchived })).rejects.toMatchObject({
      status: 422,
      message: '首选匹配方案已归档，不能设为客户偏好。',
    })
    expect(localizeApiMessage('首选匹配方案已归档，不能设为客户偏好。', 'fr')).toEqual({
      text: "Profil d'appariement préféré est archivé et ne peut pas être défini comme préférence client.",
      localized: true,
    })

    const saved = await updateCustomerPreferences(payload, ids.customerA, accounts.scopedWriter, {
      preferredExportTemplateId: ids.exportPref,
      preferredMatchingProfileId: ids.matchingPref,
      substitutePolicy: 'require_approval',
      preferredManufacturers: [' TDK ', 'tdk', 'MURATA'],
      reviewSlaHours: 12,
      reviewApprovalRequired: true,
    })
    expect(saved.preferredExportTemplateId).toBe(ids.exportPref)
    expect(saved.preferredMatchingProfileId).toBe(ids.matchingPref)
    expect(saved.substitutePolicy).toBe('require_approval')
    expect(saved.preferredManufacturers).toEqual(['TDK', 'MURATA'])
    expect(saved.reviewSlaHours).toBe(12)
    expect(saved.reviewApprovalRequired).toBe(true)
  })

  it('导出模板与匹配方案解析优先级：显式 > 强制回退 > 客户偏好 > 客户默认；偏好归档时降级', async () => {
    await updateCustomerPreferences(payload, ids.customerA, accounts.admin, {
      preferredExportTemplateId: ids.exportPref,
      preferredMatchingProfileId: ids.matchingPref,
    })

    // 未显式指定 → 命中客户偏好（优于 isDefault 的客户默认）
    const resolvedExport = await resolveExportTemplateForBom(payload, { customerId: ids.customerA })
    expect(resolvedExport?.id).toBe(ids.exportPref)
    const resolvedMatching = await resolveMatchingProfileForBom(payload, { customerId: ids.customerA })
    expect(resolvedMatching?.id).toBe(ids.matchingPref)

    // 显式指定 → 覆盖客户偏好；legacy/default → 强制回退系统默认
    expect((await resolveExportTemplateForBom(payload, { customerId: ids.customerA, templateId: ids.exportDefault }))?.id).toBe(ids.exportDefault)
    expect(await resolveExportTemplateForBom(payload, { customerId: ids.customerA, templateId: 'legacy' })).toBeNull()
    expect((await resolveMatchingProfileForBom(payload, { customerId: ids.customerA, profileId: ids.matchingDefault }))?.id).toBe(ids.matchingDefault)
    expect(await resolveMatchingProfileForBom(payload, { customerId: ids.customerA, profileId: 'default' })).toBeNull()

    // 偏好指向的模板/方案随后被归档 → 优雅降级到客户默认
    await payload.update({ collection: 'bom-export-templates', id: ids.exportPref, data: { status: 'archived' }, overrideAccess: true })
    await payload.update({ collection: 'matching-profiles', id: ids.matchingPref, data: { status: 'archived' }, overrideAccess: true })
    expect((await resolveExportTemplateForBom(payload, { customerId: ids.customerA }))?.id).toBe(ids.exportDefault)
    expect((await resolveMatchingProfileForBom(payload, { customerId: ids.customerA }))?.id).toBe(ids.matchingDefault)

    // 恢复启用状态，避免影响后续测试
    await payload.update({ collection: 'bom-export-templates', id: ids.exportPref, data: { status: 'active' }, overrideAccess: true })
    await payload.update({ collection: 'matching-profiles', id: ids.matchingPref, data: { status: 'active' }, overrideAccess: true })
  })

  it('客户品牌偏好与 strict_pn 替代料策略在真实匹配运行中生效并写入快照', async () => {
    const bom = await payload.create({
      collection: 'bom-files',
      data: {
        file: ids.stored,
        customer: ids.customerA,
        versionLabel: `${marker}-bom2.xlsx`,
        hash: `${marker}-bom2`,
        parseStatus: 'parsed',
        rowCount: 1,
      },
      overrideAccess: true,
    })
    ids.bom2 = String(bom.id)
    bomIds.push(ids.bom2)

    const row = await payload.create({
      collection: 'bom-rows',
      data: {
        bomFile: ids.bom2,
        customer: ids.customerA,
        rowNo: 1,
        refdes: 'C10',
        manufacturerPN: '',
        packageRaw: 'C0603',
        description: `贴片电容 473nF 0603 ${marker}`,
        rawData: { description: `贴片电容 473nF 0603 ${marker}` },
        normalizedData: { parameterHints: { category: '电容', package: '0603', capacitance: '473nF' } },
        currentStatus: 'parsed',
      },
      overrideAccess: true,
    })

    // 1. 允许替代料 + 优选品牌 TDK → TDK 排第一且得分高于同参数非优选品牌
    await updateCustomerPreferences(payload, ids.customerA, accounts.admin, {
      preferredMatchingProfileId: null,
      substitutePolicy: 'allow',
      preferredManufacturers: ['TDK'],
    })
    const runBrand = await runMatchingForBomFile(payload, {
      bomFileId: ids.bom2,
      customerId: ids.customerA,
      ruleVersionId: ids.ruleVersion,
      matchingProfileId: 'default',
    })
    runIds.push(runBrand.matchingRunId)
    const brandCands = runBrand.candidatesByRow.get(String(row.id)) ?? []
    expect(brandCands.length).toBeGreaterThanOrEqual(2)
    expect(String(brandCands[0].material)).toBe(ids.matB)
    expect(brandCands[0].score).toBeGreaterThan(brandCands[1].score)

    const savedRunBrand = await payload.findByID({ collection: 'matching-runs', id: runBrand.matchingRunId, depth: 0, overrideAccess: true })
    const brandStats = (savedRunBrand.stats ?? {}) as Record<string, unknown>
    expect((brandStats.customerPreferences as { preferredManufacturers?: string[] })?.preferredManufacturers).toEqual(['TDK'])

    // 2. 切换为 strict_pn → 禁用 parameter 替代，无 PN 行不再命中参数替代料
    await updateCustomerPreferences(payload, ids.customerA, accounts.admin, {
      substitutePolicy: 'strict_pn',
      preferredManufacturers: ['TDK'],
    })
    const runStrict = await runMatchingForBomFile(payload, {
      bomFileId: ids.bom2,
      customerId: ids.customerA,
      ruleVersionId: ids.ruleVersion,
      matchingProfileId: 'default',
    })
    runIds.push(runStrict.matchingRunId)
    const strictCands = runStrict.candidatesByRow.get(String(row.id)) ?? []
    expect(strictCands).toHaveLength(0)

    const savedRunStrict = await payload.findByID({ collection: 'matching-runs', id: runStrict.matchingRunId, depth: 0, overrideAccess: true })
    const strictStats = (savedRunStrict.stats ?? {}) as { matchingPolicy?: { disabled?: string[] }; customerPreferences?: { substitutePolicy?: string } }
    expect(strictStats.customerPreferences?.substitutePolicy).toBe('strict_pn')
    expect(strictStats.matchingPolicy?.disabled).toContain('parameter')
  })
})
