// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import {
  createExportTemplate,
  deleteExportTemplate,
  duplicateExportTemplate,
  EXPORT_TEMPLATE_PRESETS,
  getExportTemplate,
  listExportTemplates,
  previewExportTemplate,
  presetTemplate,
  resolveExportTemplateForBom,
  updateExportTemplate,
} from '@/modules/bom'

type Account = User & { collection: 'users' }

// BOM 导出模板集成测试（v0.17.0，真实数据库，空库自给自足）：
// 覆盖 CRUD、权限点与数据范围（全局 vs 客户专属）、同范围唯一默认、模板解析优先级、实时预览（含越权拦截）、
// Payload 集合直接写入关闭与审计日志留痕。收尾按 ID 清理。
describe('BOM 导出模板：权限、范围、唯一默认与预览', () => {
  let payload: Payload
  const marker = `int-et-${Date.now().toString(36)}`
  const ids = { custA: '', custB: '', scopedWriteRole: '', storedA: '', bomA: '', rowA: '' }
  const userIds: string[] = []
  const templateIds: string[] = []
  const accounts = {} as Record<'engineer' | 'auditor' | 'userA' | 'scopedWriterA', Account>

  const callStatus = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'ok'
    } catch (error) {
      return (error as { status?: number }).status ?? String(error)
    }
  }

  const basePreset = () => ({
    ...presetTemplate(EXPORT_TEMPLATE_PRESETS[0], 'zh'),
    name: `${marker}-tpl`,
    code: `${marker}-base`,
  })

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.custA = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.custB = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)

    // 客户范围的规则编辑角色：有 bom.read + rules.write，但 dataScope = customers（只能维护自己客户模板，不能动全局模板）
    ids.scopedWriteRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `客户模板维护 ${marker}`, code: `et-sw-${marker}`, permissions: ['bom.read', 'rules.write'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )

    const makeUser = async (email: string, role: string, accessibleCustomers?: string[]) => {
      const created = await payload.create({
        collection: 'users',
        data: {
          email,
          username: email.split('@')[0],
          password: 'TestPassword123!',
          role,
          status: 'active',
          _verified: true,
          ...(accessibleCustomers ? { accessibleCustomers } : {}),
        },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      return { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
    }

    accounts.engineer = await makeUser(`${marker}-eng@autobom.test`, await roleId(payload, 'engineer'))
    accounts.auditor = await makeUser(`${marker}-aud@autobom.test`, await roleId(payload, 'auditor'))
    accounts.userA = await makeUser(`${marker}-usrA@autobom.test`, await roleId(payload, 'user'), [ids.custA])
    accounts.scopedWriterA = await makeUser(`${marker}-swA@autobom.test`, ids.scopedWriteRole, [ids.custA])

    ids.storedA = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 64, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bomA = String(
      (await payload.create({ collection: 'bom-files', data: { file: ids.storedA, customer: ids.custA, versionLabel: `${marker}-bom.xlsx`, hash: marker, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    ids.rowA = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: { bomFile: ids.bomA, customer: ids.custA, rowNo: 1, rawData: { 单位: 'PCS' }, refdes: 'R10', qty: 5, description: '1K 0603', currentStatus: 'matched' },
          overrideAccess: true,
        })
      ).id,
    )
  })

  afterAll(async () => {
    const pool = getDbPool()
    const targets = [...templateIds, ...userIds, ids.scopedWriteRole, ids.custA, ids.custB, ids.bomA, ids.rowA, ids.storedA].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM bom_export_templates WHERE id = ANY($1::uuid[])', [templateIds])
    await pool.query('DELETE FROM bom_rows WHERE id = $1::uuid', [ids.rowA])
    await pool.query('DELETE FROM bom_files WHERE id = $1::uuid', [ids.bomA])
    await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [ids.storedA])
    for (const uid of userIds) await pool.query('DELETE FROM users WHERE id = $1::uuid', [uid])
    await pool.query('DELETE FROM roles WHERE id = $1::uuid', [ids.scopedWriteRole])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.custA, ids.custB]])
  })

  it('集合本身对 Payload REST / Local API 写操作关闭，防止绕过服务校验与审计', async () => {
    await expect(
      payload.create({
        collection: 'bom-export-templates',
        data: { name: 'illegal', sheets: [] } as never,
        user: accounts.engineer,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('权限与数据范围：无 rules.write 的审计员/普通用户不能新建；客户范围编辑不能建全局或其他客户模板', async () => {
    expect(await callStatus(() => createExportTemplate(payload, accounts.auditor, basePreset()))).toBe(403)
    // 无权限时即便提交不合法的结构也必须先返回 403，不暴露参数校验细节
    expect(await callStatus(() => createExportTemplate(payload, accounts.auditor, { name: '', sheets: [] }))).toBe(403)
    expect(await callStatus(() => createExportTemplate(payload, accounts.userA, { ...basePreset(), customerId: ids.custA }))).toBe(403)
    // 客户范围的规则编辑：不能建全局模板（403），不能建客户 B 模板（403），可以建客户 A 模板
    expect(await callStatus(() => createExportTemplate(payload, accounts.scopedWriterA, { ...basePreset(), customerId: null }))).toBe(403)
    expect(await callStatus(() => createExportTemplate(payload, accounts.scopedWriterA, { ...basePreset(), customerId: ids.custB }))).toBe(403)

    const createdA = await createExportTemplate(payload, accounts.scopedWriterA, { ...basePreset(), name: `${marker}-A1`, code: `${marker}-a1`, customerId: ids.custA, isDefault: true })
    templateIds.push(createdA.id)
    expect(createdA.customerId).toBe(ids.custA)
    expect(createdA.isDefault).toBe(true)

    // 校验重复编码 409 与非法工作表 422
    expect(await callStatus(() => createExportTemplate(payload, accounts.engineer, { ...basePreset(), code: `${marker}-a1`, customerId: ids.custA }))).toBe(409)
    expect(await callStatus(() => createExportTemplate(payload, accounts.engineer, { ...basePreset(), code: `${marker}-bad`, sheets: [] }))).toBe(422)
  })

  it('同范围唯一默认与解析优先级：显式 ID → 客户默认 → 全局默认 → null，legacy 强制回退传统 30 列', async () => {
    const globalTpl = await createExportTemplate(payload, accounts.engineer, { ...basePreset(), name: `${marker}-Global`, code: `${marker}-g1`, customerId: null, isDefault: true })
    templateIds.push(globalTpl.id)

    // 给客户 A 再建第二套默认模板：自动取消第一套的默认，不影响全局默认
    const a2 = await createExportTemplate(payload, accounts.engineer, { ...basePreset(), name: `${marker}-A2`, code: `${marker}-a2`, customerId: ids.custA, isDefault: true })
    templateIds.push(a2.id)
    const a1Reloaded = await getExportTemplate(payload, templateIds[0], accounts.engineer)
    expect(a1Reloaded.isDefault).toBe(false)
    expect((await getExportTemplate(payload, globalTpl.id, accounts.engineer)).isDefault).toBe(true)

    // 客户 A 优先解析到客户 A 的默认模板 a2；客户 B 没配专属模板，回退到全局默认 globalTpl
    expect((await resolveExportTemplateForBom(payload, { customerId: ids.custA }))?.id).toBe(a2.id)
    expect((await resolveExportTemplateForBom(payload, { customerId: ids.custB }))?.id).toBe(globalTpl.id)
    // legacy 强制返回 null（走原有 30 列）
    expect(await resolveExportTemplateForBom(payload, { customerId: ids.custA, templateId: 'legacy' })).toBeNull()
    // 客户 B 不能指定客户 A 的专属模板（422）
    expect(await callStatus(() => resolveExportTemplateForBom(payload, { customerId: ids.custB, templateId: a2.id }))).toBe(422)

    // 归档的模板不能用于导出（422）
    const archived = await updateExportTemplate(payload, a2.id, accounts.engineer, { ...basePreset(), name: `${marker}-A2`, code: `${marker}-a2`, customerId: ids.custA, status: 'archived', isDefault: true })
    expect(archived.isDefault).toBe(false)
    expect(await callStatus(() => resolveExportTemplateForBom(payload, { customerId: ids.custA, templateId: a2.id }))).toBe(422)
  })

  it('列表隔离、复制、实时预览（内置示例与真实 BOM）与删除审计', async () => {
    const bOnly = await createExportTemplate(payload, accounts.engineer, { ...basePreset(), name: `${marker}-B1`, code: `${marker}-b1`, customerId: ids.custB })
    templateIds.push(bOnly.id)

    // 普通用户 userA 看得到全局与客户 A 的模板，看不到客户 B 的模板
    const listA = await listExportTemplates(payload, accounts.userA, { status: 'all' })
    expect(listA.map((t) => t.id)).toContain(templateIds[0])
    expect(listA.map((t) => t.id)).not.toContain(bOnly.id)
    expect(await callStatus(() => getExportTemplate(payload, bOnly.id, accounts.userA))).toBe(404)

    // 复制模板生成非默认副本
    const copy = await duplicateExportTemplate(payload, templateIds[0], accounts.engineer)
    templateIds.push(copy.id)
    expect(copy.isDefault).toBe(false)
    expect(copy.name).toContain('副本')

    // 实时预览：模拟数据与真实 BOM 都能预览
    const mockPreview = await previewExportTemplate(payload, accounts.auditor, { template: basePreset() })
    expect(mockPreview.sampleSource).toBe('mock')
    expect(mockPreview.sheets[0].rows.length).toBeGreaterThan(0)

    const realPreview = await previewExportTemplate(payload, accounts.userA, { template: basePreset(), bomFileId: ids.bomA })
    expect(realPreview.sampleSource).toBe('bom')
    expect(realPreview.sheets[0].rows[0]).toContain('R10')

    // 删除模板并验证审计留痕
    await deleteExportTemplate(payload, copy.id, accounts.engineer)
    expect(await callStatus(() => getExportTemplate(payload, copy.id, accounts.engineer))).toBe(404)
    const audits = await payload.count({ collection: 'audit-logs', where: { and: [{ action: { equals: 'export_template_delete' } }, { targetId: { equals: copy.id } }] }, overrideAccess: true })
    expect(audits.totalDocs).toBe(1)
  })
})
