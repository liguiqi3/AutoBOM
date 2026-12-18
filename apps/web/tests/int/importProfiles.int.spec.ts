// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { applyProfileSpec, resolveBomImportProfile } from '@/modules/bom'
import { createImportProfile, deleteImportProfile, duplicateImportProfile, getImportProfile, listImportProfiles, updateImportProfile } from '@/modules/bom'

type Account = User & { collection: 'users' }

// 导入配置的结构化规格（v0.18.0，真实数据库，空库自给自足）：
// 权限点与数据范围、同客户唯一默认、规格校验（结构化 vs 旧写法）、Worker 解析口径（新旧合并）、审计留痕。收尾按 ID 清理
describe('导入配置的结构化规格', () => {
  let payload: Payload
  const marker = `int-ip-${Date.now().toString(36)}`
  const ids = { custA: '', custB: '', scopedRole: '' }
  const userIds: string[] = []
  const profileIds: string[] = []
  const accounts = {} as Record<'engineer' | 'auditor' | 'userA' | 'scopedWriterA', Account>

  const status = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'ok'
    } catch (error) {
      return (error as { status?: number }).status ?? String(error)
    }
  }

  const baseSpec = () => ({
    version: 1,
    columns: [{ id: 'pn', target: 'manufacturerPN', sources: ['厂商料号'], mode: 'priority' }],
    rowFilters: [{ id: 'skip-total', type: 'contains', sources: ['序号'], value: '合计' }],
  })

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.custA = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.custB = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    // 客户范围的规则编辑角色：有 rules.write，但只能动自己客户的配置
    ids.scopedRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `客户配置维护 ${marker}`, code: `ip-sw-${marker}`, permissions: ['rules.write', 'customers.read', 'bom.read'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    const makeUser = async (email: string, role: string, accessibleCustomers?: string[]) => {
      const created = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: 'TestPassword123!', role, status: 'active', _verified: true, ...(accessibleCustomers ? { accessibleCustomers } : {}) },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      return { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
    }
    accounts.engineer = await makeUser(`${marker}-eng@autobom.test`, await roleId(payload, 'engineer'))
    accounts.auditor = await makeUser(`${marker}-aud@autobom.test`, await roleId(payload, 'auditor'))
    accounts.userA = await makeUser(`${marker}-usrA@autobom.test`, await roleId(payload, 'user'), [ids.custA])
    accounts.scopedWriterA = await makeUser(`${marker}-swA@autobom.test`, ids.scopedRole, [ids.custA])
  })

  afterAll(async () => {
    const pool = getDbPool()
    const targets = [...profileIds, ...userIds, ids.scopedRole, ids.custA, ids.custB].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM bom_import_profiles WHERE id = ANY($1::uuid[])', [profileIds])
    for (const uid of userIds) await pool.query('DELETE FROM users WHERE id = $1::uuid', [uid])
    await pool.query('DELETE FROM roles WHERE id = $1::uuid', [ids.scopedRole])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.custA, ids.custB]])
  })

  it('权限与数据范围：无 rules.write 不能写；先判权限再看参数；客户范围的编辑不能动别人的客户；列表按客户范围', async () => {
    expect(await status(() => createImportProfile(payload, accounts.auditor, { profileName: 'x', customerId: ids.custA }))).toBe(403)
    expect(await status(() => createImportProfile(payload, accounts.userA, { profileName: 'x', customerId: ids.custA }))).toBe(403)
    // 无权限时即便参数不合法也先返回 403
    expect(await status(() => createImportProfile(payload, accounts.auditor, { profileName: '', customerId: '' }))).toBe(403)
    // 客户范围的规则编辑：不能给客户 B 建配置
    expect(await status(() => createImportProfile(payload, accounts.scopedWriterA, { profileName: 'x', customerId: ids.custB }))).toBe(403)
    // 没登录
    expect(await status(() => createImportProfile(payload, null, { profileName: 'x', customerId: ids.custA }))).toBe(401)

    const created = await createImportProfile(payload, accounts.scopedWriterA, { profileName: `${marker}-A1`, customerId: ids.custA, spec: baseSpec() })
    profileIds.push(created.id)
    expect(created.spec.columns).toHaveLength(1)
    const b = await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-B1`, customerId: ids.custB, spec: baseSpec() })
    profileIds.push(b.id)

    // 普通用户只看得到客户 A 的配置；读不到客户 B 的
    const listA = await listImportProfiles(payload, accounts.userA)
    expect(listA.map((item) => item.id)).toContain(created.id)
    expect(listA.map((item) => item.id)).not.toContain(b.id)
    expect(await status(() => getImportProfile(payload, b.id, accounts.userA))).toBe(404)
    // 客户范围的编辑改不了客户 B 的配置
    expect(await status(() => updateImportProfile(payload, b.id, accounts.scopedWriterA, { profileName: 'hijack' }))).toBe(403)
    expect(await status(() => deleteImportProfile(payload, b.id, accounts.scopedWriterA))).toBe(403)
  })

  it('规格校验：结构不合法 422 并带出原因；缺客户 / 缺名称 422', async () => {
    expect(await status(() => createImportProfile(payload, accounts.engineer, { profileName: 'x', customerId: ids.custA, spec: { version: 1, columns: [{ id: 'c', target: 'nope', sources: ['a'] }] } }))).toBe(422)
    expect(await status(() => createImportProfile(payload, accounts.engineer, { profileName: 'x', customerId: ids.custA, spec: { version: 1, columns: [{ id: 'c', target: 'refdes', sources: [] }] } }))).toBe(422)
    expect(await status(() => createImportProfile(payload, accounts.engineer, { profileName: '', customerId: ids.custA }))).toBe(422)
    expect(await status(() => createImportProfile(payload, accounts.engineer, { profileName: 'x' }))).toBe(422)
    try {
      await createImportProfile(payload, accounts.engineer, { profileName: 'x', customerId: ids.custA, spec: { version: 1, rowFilters: [{ id: 'r', type: 'nope' }] } })
      throw new Error('应当抛错')
    } catch (error) {
      expect(String((error as Error).message)).toContain('导入规格不合法')
    }
  })

  it('同客户唯一默认；空规格统一存成规范形态；复制生成非默认副本；删除留审计', async () => {
    // 没给规格的配置：存进库的是规范的空规格（带 version），而不是裸的 {}
    const first = await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-D1`, customerId: ids.custA, isDefault: true })
    profileIds.push(first.id)
    expect(first.spec).toEqual({ version: 1 })
    const second = await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-D2`, customerId: ids.custA, isDefault: true })
    profileIds.push(second.id)
    expect((await getImportProfile(payload, first.id, accounts.engineer)).isDefault).toBe(false)
    expect((await getImportProfile(payload, second.id, accounts.engineer)).isDefault).toBe(true)

    const copy = await duplicateImportProfile(payload, second.id, accounts.engineer)
    profileIds.push(copy.id)
    expect(copy.isDefault).toBe(false)
    expect(copy.profileName).toContain('副本')
    // 副本的规格与原件完全一致（复制路径也要给出同一个规范形态）
    const source = await getImportProfile(payload, second.id, accounts.engineer)
    const copied = await getImportProfile(payload, copy.id, accounts.engineer)
    expect(copied.spec).toEqual(source.spec)
    expect(copied.spec).toEqual({ version: 1 })
    // 列表按「默认优先、其余按名称」排。先建的非默认配置名称排在最前、默认的后建：Local API 的多字段排序写成一个字符串时
    // 整个排序会被丢掉、退回按创建时间倒序（2026-12-18 量到），默认的那一份就不在第一位了
    const plain = await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-AAA-plain`, customerId: ids.custB })
    profileIds.push(plain.id)
    const preferred = await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-ZZZ-default`, customerId: ids.custB, isDefault: true })
    profileIds.push(preferred.id)
    const ordered = await listImportProfiles(payload, accounts.engineer, { customerId: ids.custB })
    expect(ordered.map((item) => [item.profileName, item.isDefault])).toEqual([
      [`${marker}-ZZZ-default`, true],
      [`${marker}-AAA-plain`, false],
      [`${marker}-B1`, false],
    ])

    await deleteImportProfile(payload, copy.id, accounts.engineer)
    expect(await status(() => getImportProfile(payload, copy.id, accounts.engineer))).toBe(404)
    const audits = await payload.count({ collection: 'audit-logs', where: { and: [{ action: { equals: 'import_profile_delete' } }, { targetId: { equals: copy.id } }] }, overrideAccess: true })
    expect(audits.totalDocs).toBe(1)

    // 不指定 ID 时取该客户的默认配置（second 是默认，first 被自动取消）
    const byDefault = await resolveBomImportProfile(payload, { customerId: ids.custA })
    expect(byDefault?.profileId).toBe(second.id)
  })

  it('Worker 口径：结构化规格、旧写法、两者叠加 都解析成同一份规格；归属校验', async () => {
    const structured = await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-S`, customerId: ids.custA, spec: { ...baseSpec(), derivedFields: [{ id: 'q', type: 'refdes_count', target: 'qty', source: '位号' }] } })
    profileIds.push(structured.id)
    const resolved = await resolveBomImportProfile(payload, { customerId: ids.custA, importProfileId: structured.id })
    expect(resolved?.hasRules).toBe(true)
    expect(resolved?.spec.columns?.[0].sources).toEqual(['厂商料号'])
    expect(resolved?.spec.derivedFields).toHaveLength(1)

    // 旧写法（只有 headerMappings / sheetRules）翻译成规格后照样生效
    const legacy = (await payload.create({
      collection: 'bom-import-profiles',
      data: {
        profileName: `${marker}-L`,
        customer: ids.custA,
        headerMappings: { manufacturerPN: ['厂商料号'], customerPN: ['客户物料号'] },
        sheetRules: { sheetName: '客户BOM' },
        rowStartRules: { headerRow: 2 },
        requiredFields: ['manufacturerPN'],
      } as never,
      overrideAccess: true,
    })) as { id: string }
    profileIds.push(legacy.id)
    const legacyResolved = await resolveBomImportProfile(payload, { customerId: ids.custA, importProfileId: legacy.id })
    expect(legacyResolved?.parse).toEqual({ sheetName: '客户BOM', headerRow: 2 })
    expect(legacyResolved?.spec.columns?.map((column) => [column.target, column.sources[0]])).toEqual([
      ['manufacturerPN', '厂商料号'],
      ['customerPN', '客户物料号'],
    ])
    expect(legacyResolved?.requiredFields).toEqual(['manufacturerPN'])

    // 叠加：同一目标字段以新规格为准，旧别名只补新规格没写的字段
    await payload.update({
      collection: 'bom-import-profiles',
      id: legacy.id,
      data: { spec: { version: 1, columns: [{ id: 'pn', target: 'manufacturerPN', sources: ['MPN'] }], rowFilters: [{ id: 'f', type: 'dnp', sources: ['备注'] }] } } as never,
      overrideAccess: true,
    })
    const merged = await resolveBomImportProfile(payload, { customerId: ids.custA, importProfileId: legacy.id })
    const pnColumns = merged?.spec.columns?.filter((column) => column.target === 'manufacturerPN') ?? []
    expect(pnColumns).toHaveLength(1)
    expect(pnColumns[0].sources).toEqual(['MPN'])
    expect(merged?.spec.columns?.find((column) => column.target === 'customerPN')?.sources).toEqual(['客户物料号'])
    expect(merged?.spec.rowFilters).toHaveLength(1)
    expect(merged?.spec.sheet).toEqual({ name: '客户BOM', headerRow: 2 })

    // 配置不属于这个客户时报错（Worker 失败回写链路会呈现）
    await expect(resolveBomImportProfile(payload, { customerId: ids.custB, importProfileId: structured.id })).rejects.toThrow('不属于当前客户')
  })

  it('applyProfileSpec：没有规格时原样返回；有规格时过滤与推导生效', () => {
    const records = [
      { rowNo: 2, raw: { 序号: 1, 位号: 'R1,R2', 厂商料号: 'RC1' } },
      { rowNo: 3, raw: { 序号: '合计', 位号: '', 厂商料号: '' } },
    ]
    const untouched = applyProfileSpec(records, undefined)
    expect(untouched.records).toBe(records)
    expect(untouched.skipped).toEqual([])

    const applied = applyProfileSpec(records, {
      version: 1,
      columns: [{ id: 'pn', target: 'manufacturerPN', sources: ['厂商料号'] }],
      rowFilters: [{ id: 'skip-total', type: 'contains', sources: ['序号'], value: '合计' }],
      derivedFields: [{ id: 'q', type: 'refdes_count', target: 'qty', source: '位号' }],
    })
    expect(applied.skipped).toEqual([{ rowNo: 3, filterId: 'skip-total' }])
    expect(applied.records).toHaveLength(1)
    expect(applied.records[0].raw.制造商零件编号).toBe('RC1')
    expect(applied.records[0].raw.数量).toBe('2')
    expect(applied.records[0].raw.__spec).toBeUndefined()
  })
})
