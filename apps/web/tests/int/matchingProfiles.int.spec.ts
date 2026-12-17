// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import {
  createMatchingProfile,
  deleteMatchingProfile,
  duplicateMatchingProfile,
  getMatchingProfile,
  listMatchingProfiles,
  resolveMatchingProfileForBom,
  trialRunMatching,
  updateMatchingProfile,
} from '@/modules/matching'

type Account = User & { collection: 'users' }

// 匹配方案（v0.19.0，真实数据库，空库自给自足）：CRUD、权限与范围、唯一默认、解析优先级、试跑对比只读、审计
describe('匹配方案', () => {
  let payload: Payload
  const marker = `int-mp-${Date.now().toString(36)}`
  const ids = { custA: '', custB: '', scopedRole: '', material: '', param: '', stored: '', bom: '', run: '', row: '', ruleVersion: '' }
  const userIds: string[] = []
  const profileIds: string[] = []
  const bomIds: string[] = []
  const accounts = {} as Record<'engineer' | 'auditor' | 'userA' | 'scopedWriterA', Account>

  const status = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'ok'
    } catch (error) {
      return (error as { status?: number }).status ?? String(error)
    }
  }
  const basePolicy = () => ({ version: 1, candidateLimit: 3, pnFuzzyEnabled: false })

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.custA = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.custB = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    ids.scopedRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `客户方案维护 ${marker}`, code: `mp-sw-${marker}`, permissions: ['rules.write', 'bom.read', 'customers.read'], dataScope: 'customers', isSystem: false, status: 'active' },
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

    // 一份匹配完成的 BOM：一行、一个精确 PN 命中的物料，供试跑对比
    ids.material = String(
      (await payload.create({ collection: 'materials', data: { materialCode: `${marker}-M`, normalizedName: '贴片电阻 10K 0603', manufacturerPN: `${marker}-PN`, category: '电阻', defaultPackage: '0603', lifecycleStatus: 'active' }, overrideAccess: true })).id,
    )
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 64, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (await payload.create({ collection: 'bom-files', data: { file: ids.stored, customer: ids.custA, versionLabel: `${marker}-bom.xlsx`, hash: marker, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    bomIds.push(ids.bom)
    const { ensureDefaultRuleVersion } = await import('@/modules/matching')
    ids.ruleVersion = String((await ensureDefaultRuleVersion(payload)).id)
    ids.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.bom, customer: ids.custA, ruleVersion: ids.ruleVersion, status: 'completed', finishedAt: new Date().toISOString(), stats: { rowCount: 1, matchedRows: 1 } },
          overrideAccess: true,
        })
      ).id,
    )
    ids.row = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: { bomFile: ids.bom, customer: ids.custA, rowNo: 1, rawData: { 厂商料号: `${marker}-PN` }, refdes: 'R1', manufacturerPN: `${marker}-PN`, description: '贴片电阻 10K 0603', currentStatus: 'matched', normalizedData: { parameterHints: { category: '电阻', package: '0603' } } },
          overrideAccess: true,
        })
      ).id,
    )
  })

  afterAll(async () => {
    const pool = getDbPool()
    const targets = [...profileIds, ...userIds, ids.scopedRole, ids.custA, ids.custB, ...bomIds, ids.run, ids.row, ids.stored, ids.material].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM matching_profiles WHERE id = ANY($1::uuid[])', [profileIds])
    await pool.query('DELETE FROM matching_candidates WHERE matching_run_id = $1::uuid', [ids.run])
    await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id = $1::uuid', [ids.row])
    await pool.query('DELETE FROM bom_rows WHERE id = $1::uuid', [ids.row])
    await pool.query('DELETE FROM matching_runs WHERE id = $1::uuid', [ids.run])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomIds])
    await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [ids.stored])
    await pool.query('DELETE FROM materials WHERE id = $1::uuid', [ids.material])
    for (const uid of userIds) await pool.query('DELETE FROM users WHERE id = $1::uuid', [uid])
    await pool.query('DELETE FROM roles WHERE id = $1::uuid', [ids.scopedRole])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.custA, ids.custB]])
  })

  it('集合对 Payload REST 写操作关闭；权限先于参数校验；客户范围的编辑不能动别的客户与全局', async () => {
    await expect(
      payload.create({ collection: 'matching-profiles', data: { name: 'illegal', policy: {} } as never, user: accounts.engineer, overrideAccess: false }),
    ).rejects.toThrow()
    expect(await status(() => createMatchingProfile(payload, accounts.auditor, { name: 'x', customerId: ids.custA }))).toBe(403)
    expect(await status(() => createMatchingProfile(payload, accounts.auditor, { name: '', customerId: '' }))).toBe(403)
    expect(await status(() => createMatchingProfile(payload, null, { name: 'x' }))).toBe(401)
    expect(await status(() => createMatchingProfile(payload, accounts.userA, { name: 'x', customerId: ids.custA }))).toBe(403)
    // 客户范围的规则编辑：不能建全局方案、不能给客户 B 建
    expect(await status(() => createMatchingProfile(payload, accounts.scopedWriterA, { name: 'x', customerId: null }))).toBe(403)
    expect(await status(() => createMatchingProfile(payload, accounts.scopedWriterA, { name: 'x', customerId: ids.custB }))).toBe(403)
    // 结构不合法 422
    expect(await status(() => createMatchingProfile(payload, accounts.engineer, { name: 'x', customerId: ids.custA, policy: { candidateLimit: 99 } }))).toBe(422)
    expect(await status(() => createMatchingProfile(payload, accounts.engineer, { name: 'x', customerId: ids.custA, policy: { order: ['nope'] } }))).toBe(422)

    const a = await createMatchingProfile(payload, accounts.scopedWriterA, { name: `${marker}-A1`, customerId: ids.custA, policy: basePolicy() })
    profileIds.push(a.id)
    expect(a.policy.candidateLimit).toBe(3)
    expect(a.policy.pnFuzzyEnabled).toBe(false)
    const b = await createMatchingProfile(payload, accounts.engineer, { name: `${marker}-B1`, customerId: ids.custB })
    profileIds.push(b.id)
    const globalProfile = await createMatchingProfile(payload, accounts.engineer, { name: `${marker}-G1`, customerId: null })
    profileIds.push(globalProfile.id)
    // 编码重复 409
    expect(await status(() => createMatchingProfile(payload, accounts.engineer, { name: 'dup', customerId: ids.custA, code: a.code }))).toBe(409)

    // 列表按范围：普通用户看得到客户 A 与全局，看不到客户 B
    const listA = await listMatchingProfiles(payload, accounts.userA)
    expect(listA.map((item) => item.id)).toContain(a.id)
    expect(listA.map((item) => item.id)).toContain(globalProfile.id)
    expect(listA.map((item) => item.id)).not.toContain(b.id)
    expect(await status(() => getMatchingProfile(payload, b.id, accounts.userA))).toBe(404)
    expect(await status(() => updateMatchingProfile(payload, b.id, accounts.scopedWriterA, { name: 'hijack' }))).toBe(403)
    expect(await status(() => deleteMatchingProfile(payload, globalProfile.id, accounts.scopedWriterA))).toBe(403)
    // 列表的调整项数：a 调了 2 项，b 什么都没调
    expect(listA.find((item) => item.id === a.id)?.tunedCount).toBe(2)
    expect(listA.find((item) => item.id === globalProfile.id)?.tunedCount).toBe(0)
  })

  it('同范围唯一默认；复制生成非默认副本；删除留审计', async () => {
    const first = await createMatchingProfile(payload, accounts.engineer, { name: `${marker}-D1`, customerId: ids.custA, isDefault: true })
    profileIds.push(first.id)
    const second = await createMatchingProfile(payload, accounts.engineer, { name: `${marker}-D2`, customerId: ids.custA, isDefault: true })
    profileIds.push(second.id)
    expect((await getMatchingProfile(payload, first.id, accounts.engineer)).isDefault).toBe(false)
    expect((await getMatchingProfile(payload, second.id, accounts.engineer)).isDefault).toBe(true)
    const copy = await duplicateMatchingProfile(payload, second.id, accounts.engineer)
    profileIds.push(copy.id)
    expect(copy.isDefault).toBe(false)
    expect(copy.name).toContain('副本')
    await deleteMatchingProfile(payload, copy.id, accounts.engineer)
    expect(await status(() => getMatchingProfile(payload, copy.id, accounts.engineer))).toBe(404)
    const audits = await payload.count({ collection: 'audit-logs', where: { and: [{ action: { equals: 'matching_profile_delete' } }, { targetId: { equals: copy.id } }] }, overrideAccess: true })
    expect(audits.totalDocs).toBe(1)
    // 归档的方案设默认不生效
    const archived = await updateMatchingProfile(payload, first.id, accounts.engineer, { name: `${marker}-D1`, customerId: ids.custA, status: 'archived', isDefault: true })
    expect(archived.isDefault).toBe(false)
  })

  it('解析优先级：显式 ID → 客户默认 → 全局默认 → null；default 强制系统策略；跨客户与归档拒绝', async () => {
    // 客户 A：默认 second；客户 B：没有默认 → 全局默认（全局目前没有默认）→ null
    expect((await resolveMatchingProfileForBom(payload, { customerId: ids.custA }))?.name).toBe(`${marker}-D2`)
    expect(await resolveMatchingProfileForBom(payload, { customerId: ids.custB })).toBeNull()
    expect(await resolveMatchingProfileForBom(payload, { customerId: ids.custA, profileId: 'default' })).toBeNull()
    const b = profileIds[1]
    expect((await resolveMatchingProfileForBom(payload, { customerId: ids.custB, profileId: b }))?.id).toBe(b)
    // 客户 A 的方案不能给客户 B 用
    expect(await status(() => resolveMatchingProfileForBom(payload, { customerId: ids.custB, profileId: profileIds[0] }))).toBe(422)
    // 归档的方案不能用于匹配：profileIds 顺序是 [a, b, global, first, second]，first 在上一个用例里被归档
    const archivedId = profileIds[3]
    expect(await status(() => resolveMatchingProfileForBom(payload, { customerId: ids.custA, profileId: archivedId }))).toBe(422)
    expect(await status(() => resolveMatchingProfileForBom(payload, { customerId: ids.custA, profileId: '00000000-0000-4000-8000-000000000000' }))).toBe(404)
    // 全局设默认后客户 B 回退到全局
    const globalProfile = await updateMatchingProfile(payload, profileIds[2], accounts.engineer, { name: `${marker}-G1`, customerId: null, isDefault: true })
    expect(globalProfile.isDefault).toBe(true)
    expect((await resolveMatchingProfileForBom(payload, { customerId: ids.custB }))?.id).toBe(profileIds[2])
    // 客户 A 的默认仍优先于全局
    expect((await resolveMatchingProfileForBom(payload, { customerId: ids.custA }))?.name).toBe(`${marker}-D2`)
  })

  it('试跑对比：只读、校验方案、逐行给出基线与方案候选；方案关掉 PN 后那一行失去候选', async () => {
    // 只读审计员有 bom.read 且范围是全部：可以试跑（看），但不能建方案
    expect(await status(() => trialRunMatching(payload, { bomFileId: ids.bom, policy: { version: 1 } }, accounts.auditor))).toBe('ok')
    expect(await status(() => trialRunMatching(payload, { bomFileId: ids.bom, policy: { candidateLimit: 99 } }, accounts.engineer))).toBe(422)
    expect(await status(() => trialRunMatching(payload, { bomFileId: '00000000-0000-4000-8000-000000000000', policy: { version: 1 } }, accounts.engineer))).toBe(404)

    const before = await payload.count({ collection: 'matching-runs', where: { bomFile: { equals: ids.bom } }, overrideAccess: true })
    const baseline = { version: 1 }
    const result = await trialRunMatching(payload, { bomFileId: ids.bom, policy: { version: 1, disabled: ['pn'] }, baselinePolicy: baseline }, accounts.engineer)
    // 只读：没有新增匹配运行
    expect((await payload.count({ collection: 'matching-runs', where: { bomFile: { equals: ids.bom } }, overrideAccess: true })).totalDocs).toBe(before.totalDocs)
    expect(result.rowCount).toBe(1)
    expect(result.rows[0].baseline.map((candidate) => candidate.material)).toEqual([ids.material])
    expect(result.rows[0].trial).toEqual([])
    expect(result).toMatchObject({ changedRows: 1, lostRows: 1, gainedRows: 0, baselineMatched: 1, trialMatched: 0 })
    expect(result.materialNames[ids.material]).toBe('贴片电阻 10K 0603')

    // 相同方案：没有变化
    const same = await trialRunMatching(payload, { bomFileId: ids.bom, policy: { version: 1 }, baselinePolicy: baseline }, accounts.engineer)
    expect(same).toMatchObject({ changedRows: 0, lostRows: 0, gainedRows: 0 })
  })
})
