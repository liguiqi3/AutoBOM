// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import config from '@/payload.config'
import type { User } from '@/payload-types'
import { getDbPool } from '@/lib/db/pool'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { createDraftFromVersions } from '@/modules/rules'
import { ruleVersionPublicationProblem } from '@/modules/matching/services/ruleVersionGuard'
import { transitionRuleVersion, updateDraftOnly } from '@/modules/rules'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import { lockTeardown } from '../helpers/teardownLock'

// 规则版本生命周期（真实数据库 + 集合钩子）：
// 不完整草稿不可发布 → 多个草稿合并为完整草稿 → 发布后规则锁定、只能归档 → 归档为终态不可删除；
// 后台里用到的几条：读取时算出的条数与状态说明、只有草稿可改、流转只限管理员、不能凭空新建版本
describe('规则版本生命周期', () => {
  let payload: Payload
  const createdVersionIds: string[] = []
  // 用例中会被删除的规则无法在清理时按版本反查，必须在创建时记下 ID 以便连带清理其审计记录
  const createdRuleIds: string[] = []
  let mergedDraftId = ''
  const marker = `int-rule-${Date.now().toString(36)}`
  const userIds: string[] = []

  const createRule = async (args: Parameters<Payload['create']>[0]): Promise<{ id: string }> => {
    const doc = (await payload.create(args)) as { id: string }
    createdRuleIds.push(doc.id)
    return doc
  }

  const createSource = async (suffix: string) => {
    const version = await payload.create({
      collection: 'rule-versions',
      data: { versionCode: `${marker}-${suffix}`, status: 'draft', hash: `${marker}-${suffix}` },
      overrideAccess: true,
    })
    createdVersionIds.push(version.id)
    return version
  }

  const userDoc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as User & {
      collection: 'users'
    }

  beforeAll(async () => {
    payload = await getPayload({ config })
    for (const role of ['engineer', 'admin', 'user'] as const) {
      const user = await payload.create({
        collection: 'users',
        data: {
          email: `${marker}-${role}@autobom.test`,
          password: 'TestPassword123!',
          role: await roleId(payload, role),
          status: 'active',
          _verified: true,
        } as never,
        overrideAccess: true,
      })
      userIds.push(user.id)
    }
  })

  afterAll(async () => {
    // 归档版本按设计不可经 API 删除，用例数据改用 SQL 硬清理；只按本用例记录的版本 ID 定位，不触碰既有数据。
    // 第 5 条用例会调用真实的发布流转，draft 在被归档前的短暂窗口里是最新已发布版本，并行跑的匹配用例可能采样到它；
    // 先把本用例仍处于 published 的版本退回 archived、确保库里有系统默认版本，再把期间被采样到的 matching_runs 改指过去，避免外键挡住删除
    const pool = getDbPool()
    if (createdVersionIds.length > 0) {
      await pool.query("UPDATE rule_versions SET status = 'archived' WHERE id = ANY($1::uuid[]) AND status = 'published'", [createdVersionIds])
    }
    const fallback = await ensureDefaultRuleVersion(payload)
    const ruleTables = { 'classification-rules': 'classification_rules', 'package-rules': 'package_rules', 'regex-patterns': 'regex_patterns' }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      const ruleIdRows: Array<{ id: string }> = []
      for (const table of Object.values(ruleTables)) {
        ruleIdRows.push(...(await client.query<{ id: string }>(`SELECT id FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [createdVersionIds])).rows)
      }
      const auditTargetIds = [...createdVersionIds, ...createdRuleIds, ...ruleIdRows.map((row) => row.id)]
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, [...auditTargetIds, ...userIds]])
      if (createdVersionIds.length > 0 && !createdVersionIds.includes(fallback.id)) {
        await client.query('UPDATE matching_runs SET rule_version_id = $1 WHERE rule_version_id = ANY($2::uuid[])', [fallback.id, createdVersionIds])
      }
      for (const table of Object.values(ruleTables)) {
        await client.query(`DELETE FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [createdVersionIds])
      }
      await client.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [createdVersionIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })

  it('缺少规则族的草稿不满足发布门槛', async () => {
    const partial = await createSource('partial')
    await createRule({
      collection: 'regex-patterns',
      data: { ruleVersion: partial.id, name: '电阻阻值标准化', pattern: 'R\\d+', flags: 'i', targetField: '电阻阻值标准化', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    expect(await ruleVersionPublicationProblem(payload, partial)).toEqual({ code: 'missing_family', collection: 'classification-rules' })
  })

  it('多个草稿合并为完整草稿：去重、统一指向新版本并通过发布门槛', async () => {
    const left = await createSource('left')
    const right = await createSource('right')
    const classification = { name: '电阻', priority: 100, conditions: { keyword: '电阻' }, outputs: { category: '电阻' }, enabled: true }
    for (const version of [left, right]) {
      await createRule({ collection: 'classification-rules', data: { ruleVersion: version.id, ...classification }, overrideAccess: true })
    }
    await createRule({
      collection: 'package-rules',
      data: { ruleVersion: left.id, normalizedPackage: '0603', aliases: [{ value: '0603-2' }], priority: 100, enabled: true },
      overrideAccess: true,
    })
    await createRule({
      collection: 'regex-patterns',
      data: { ruleVersion: right.id, name: '容值标准化', pattern: '\\d+[NU]\\d', flags: 'i', targetField: '容值标准化', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })

    // 不指定版本号：走默认的 bundle-日期-序号 命名，验证合并草稿能直接通过发布门槛
    const merged = await createDraftFromVersions(payload, { sourceVersionIds: [left.id, right.id] })
    createdVersionIds.push(merged.id)
    mergedDraftId = merged.id
    expect(merged.versionCode).toMatch(/^bundle-\d{8}-\d+$/)
    for (const collection of ['classification-rules', 'package-rules', 'regex-patterns'] as const) {
      createdRuleIds.push(...(await payload.find({ collection, where: { ruleVersion: { equals: merged.id } }, limit: 50, depth: 0, overrideAccess: true })).docs.map((doc) => doc.id))
    }

    expect(merged.counts).toEqual({ 'classification-rules': 1, 'package-rules': 1, 'regex-patterns': 1 })
    expect(merged.skippedDuplicates).toBe(1)
    // 来源版本不被改动
    const sourceRules = await payload.find({ collection: 'package-rules', where: { ruleVersion: { equals: left.id } }, limit: 0, overrideAccess: true })
    expect(sourceRules.totalDocs).toBe(1)
    expect(await ruleVersionPublicationProblem(payload, merged)).toBeNull()
  })

  it('草稿版本可连同规则一起删除', async () => {
    const disposable = await createSource('disposable')
    await createRule({
      collection: 'package-rules',
      data: { ruleVersion: disposable.id, normalizedPackage: '0805', aliases: [], priority: 100, enabled: true },
      overrideAccess: true,
    })
    await payload.delete({ collection: 'rule-versions', id: disposable.id, overrideAccess: true })
    const rules = await payload.find({ collection: 'package-rules', where: { ruleVersion: { equals: disposable.id } }, limit: 0, overrideAccess: true })
    expect(rules.totalDocs).toBe(0)
    await expect(payload.findByID({ collection: 'rule-versions', id: disposable.id, overrideAccess: true })).rejects.toThrow()
  })

  it('发布后规则锁定且只能归档，归档为终态且不可删除', async () => {
    const merged = (await payload.find({ collection: 'rule-versions', where: { id: { equals: mergedDraftId } }, limit: 1, overrideAccess: true })).docs[0]
    // 发布但不让它成为运行采用的「最新已发布版本」：即使用例中途失败，别的用例的匹配也不会采样它
    await publishRuleVersionQuietly(payload, merged.id)

    const pattern = (await payload.find({ collection: 'regex-patterns', where: { ruleVersion: { equals: merged.id } }, limit: 1, overrideAccess: true })).docs[0]
    await expect(payload.update({ collection: 'regex-patterns', id: pattern.id, data: { enabled: false }, overrideAccess: true })).rejects.toThrow('不可原地修改')
    await expect(payload.delete({ collection: 'regex-patterns', id: pattern.id, overrideAccess: true })).rejects.toThrow('不可原地修改')
    await expect(payload.update({ collection: 'rule-versions', id: merged.id, data: { status: 'draft' }, overrideAccess: true })).rejects.toThrow('不可原地覆盖')
    // 状态不变的内容修改同样不行：访问控制之外（系统调用、批量更新）还有钩子把关
    await expect(payload.update({ collection: 'rule-versions', id: merged.id, data: { description: '改描述' }, overrideAccess: true })).rejects.toThrow('不可原地覆盖')
    await expect(payload.delete({ collection: 'rule-versions', id: merged.id, overrideAccess: true })).rejects.toThrow('不可删除')

    await payload.update({ collection: 'rule-versions', id: merged.id, data: { status: 'archived' }, overrideAccess: true })
    await expect(payload.update({ collection: 'rule-versions', id: merged.id, data: { status: 'published' }, overrideAccess: true })).rejects.toThrow('不可重新编辑')
    await expect(payload.update({ collection: 'rule-versions', id: merged.id, data: { description: '改描述' }, overrideAccess: true })).rejects.toThrow('不可重新编辑')

    // 发布与归档在审计中记为语义化动作
    const audit = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: merged.id } }, limit: 10, sort: '-createdAt', overrideAccess: true })
    expect(audit.docs.map((log) => log.action)).toEqual(expect.arrayContaining(['publish', 'archive']))
  })

  it('条数与状态说明在有人操作的读取上算出；系统读取不算', async () => {
    const engineer = await userDoc(userIds[0])
    const incomplete = await createSource('incomplete')
    const read = await payload.findByID({ collection: 'rule-versions', id: incomplete.id, depth: 0, overrideAccess: false, user: engineer })
    expect(read.classificationCount).toBe(0)
    expect(read.packageCount).toBe(0)
    expect(read.regexCount).toBe(0)
    expect(read.isActive).toBe(false)
    // 缺分类规则：状态说明直接写出缺什么
    expect(read.stateNote).toContain('分类规则')

    // 运行采用的版本 = 已发布版本里 publishedAt 最新的一个
    const published = await payload.find({ collection: 'rule-versions', where: { status: { equals: 'published' } }, limit: 100, depth: 0, overrideAccess: true })
    const newest = [...published.docs].sort((left, right) => String(right.publishedAt ?? '').localeCompare(String(left.publishedAt ?? '')))[0]
    const inService = await payload.findByID({ collection: 'rule-versions', id: newest.id, depth: 0, overrideAccess: false, user: engineer })
    expect(inService.isActive).toBe(true)
    expect(inService.stateNote).toContain('运行中')

    // 系统读取（导入、复制草稿时规则钩子反复读版本）不带这些数字
    const system = await payload.findByID({ collection: 'rule-versions', id: incomplete.id, depth: 0, overrideAccess: true })
    expect(system.classificationCount).toBeUndefined()
    expect(system.stateNote).toBeUndefined()
  })

  it('只有草稿可改；流转只限系统管理员；不能凭空新建版本', async () => {
    const engineer = await userDoc(userIds[0])
    const admin = await userDoc(userIds[1])
    const outsider = await userDoc(userIds[2])
    const request = (user: { id: string }) => ({ payload, context: {}, user, overrideAccess: false }) as never

    // 更新权限：归档版本（上一个用例留下的）不可改；草稿管理人员可改；普通用户一律不可改
    expect(await updateDraftOnly({ req: request(admin), id: mergedDraftId })).toBe(false)
    const editable = await createSource('editable')
    expect(await updateDraftOnly({ req: request(admin), id: editable.id })).toBe(true)
    expect(await updateDraftOnly({ req: request(engineer), id: editable.id })).toBe(true)
    expect(await updateDraftOnly({ req: request(outsider), id: editable.id })).toBe(false)
    // 已归档的版本经普通更新什么都改不了：访问控制直接拒绝
    await expect(
      payload.update({ collection: 'rule-versions', id: mergedDraftId, data: { description: '改描述' }, overrideAccess: false, user: admin }),
    ).rejects.toMatchObject({ status: 403 })

    // 版本只能由导入、复制/合并产生。万一真的建出来了，也把 ID 记进清理清单，不给库里留垃圾
    const manual: unknown = await payload
      .create({ collection: 'rule-versions', data: { versionCode: `${marker}-manual`, hash: 'x' }, overrideAccess: false, user: admin })
      .then((doc) => doc, (error: unknown) => error)
    if (manual && typeof manual === 'object' && 'id' in manual) createdVersionIds.push(String(manual.id))
    expect(manual).toMatchObject({ status: 403 })

    // 从归档的完整版本复制出一份草稿，在它上面走一遍流转
    const draft = await createDraftFromVersions(payload, { sourceVersionIds: [mergedDraftId], user: admin })
    createdVersionIds.push(draft.id)
    for (const collection of ['classification-rules', 'package-rules', 'regex-patterns'] as const) {
      createdRuleIds.push(...(await payload.find({ collection, where: { ruleVersion: { equals: draft.id } }, limit: 50, depth: 0, overrideAccess: true })).docs.map((doc) => doc.id))
    }
    // 完整的草稿：状态说明是「候选」
    const asEngineer = await payload.findByID({ collection: 'rule-versions', id: draft.id, depth: 0, overrideAccess: false, user: engineer })
    expect(asEngineer.stateNote).toContain('候选')

    // 流转要有「规则版本：复制合并、发布、归档」权限点（物料工程师没有）：走流转接口如此，绕开它直接改草稿的状态也如此
    // （草稿本身对有「维护规则」权限的可写）。拒绝原因点名缺的权限点
    const noPublish = '当前账号没有「规则版本：复制合并、发布、归档」权限，不能发布或归档规则版本。'
    await expect(transitionRuleVersion(payload, { id: draft.id, status: 'published', user: engineer })).rejects.toMatchObject({ status: 403, message: noPublish })
    await expect(
      payload.update({ collection: 'rule-versions', id: draft.id, data: { status: 'published' }, overrideAccess: false, user: engineer }),
    ).rejects.toMatchObject({ status: 403, message: noPublish })

    // 发布门槛：不完整的草稿经流转接口也发不出去，原因可读
    await expect(transitionRuleVersion(payload, { id: editable.id, status: 'published', user: admin })).rejects.toMatchObject({
      status: 422,
      message: '缺分类规则，不能发布。',
    })

    const published = await transitionRuleVersion(payload, { id: draft.id, status: 'published', user: admin })
    expect(published.status).toBe('published')
    expect(published.publishedAt).toBeTruthy()
    // 立刻把发布时间拨回极早，缩短它作为「最新已发布版本」被并行匹配用例采样到的窗口
    await getDbPool().query("UPDATE rule_versions SET published_at = '2000-01-01T00:00:00.000Z' WHERE id = $1", [draft.id])

    // 发布后整份只读：普通更新连描述都改不了；归档走流转接口
    await expect(
      payload.update({ collection: 'rule-versions', id: draft.id, data: { description: '改描述' }, overrideAccess: false, user: admin }),
    ).rejects.toMatchObject({ status: 403 })
    const archived = await transitionRuleVersion(payload, { id: draft.id, status: 'archived', user: admin })
    expect(archived.status).toBe('archived')
    // 归档是终态
    await expect(transitionRuleVersion(payload, { id: draft.id, status: 'published', user: admin })).rejects.toMatchObject({
      status: 422,
      message: '已归档规则版本不可重新编辑或发布，请复制为新草稿版本。',
    })
  })

  // 后台界面是英文时，拒绝原因也是英文：钩子按请求上下文里的后台语言取词。
  // （经流转接口被拒的原因由路由这一层按请求语言返回，见端到端用例）
  it('拒绝原因跟随后台界面的语言', async () => {
    const engineer = await userDoc(userIds[0])
    // 每次调用新建一个请求对象：Payload 会在本地调用时往传入的 req 上写 user 等字段，复用同一个对象会带上上一次调用的身份
    const inEnglish = () => ({ i18n: { language: 'en', t: (key: string) => key } }) as never
    // 上一个用例归档的版本：已归档是终态
    await expect(
      payload.update({ collection: 'rule-versions', id: mergedDraftId, data: { description: 'edit' }, overrideAccess: true, req: inEnglish() }),
    ).rejects.toMatchObject({ status: 422, message: 'An archived rule version cannot be edited or published again. Copy it as a new draft.' })

    const draft = await createSource('locale')
    await expect(
      payload.update({ collection: 'rule-versions', id: draft.id, data: { status: 'published' }, overrideAccess: false, user: engineer, req: inEnglish() }),
    ).rejects.toMatchObject({
      status: 403,
      message: 'This account does not hold the “Rule versions: copy, merge, publish, archive” permission and cannot publish or archive rule versions.',
    })
    // 发布门槛：什么规则都没有的草稿，先报缺分类规则
    await expect(
      payload.update({ collection: 'rule-versions', id: draft.id, data: { status: 'published' }, overrideAccess: true, req: inEnglish() }),
    ).rejects.toMatchObject({ status: 422, message: 'Missing classification rules; cannot be published.' })
  })
})
