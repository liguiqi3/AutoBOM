// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { createDraftFromVersions } from '@/modules/rules'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'

// 正则算子的录入口径（真实数据库 + 集合钩子 + 访问控制），与后台表单同一条路径：
// 目标字段跟随名称、同版本内同名同表达式只留一条、创建后不能改规则版本；
// 已发布版本里的算子只读；只读审计员不能写；合并草稿时来源之间本来重复的算子照常复制
describe('正则算子录入规则', () => {
  let payload: Payload
  const marker = `int-op-${Date.now().toString(36)}`
  const versionIds: string[] = []
  const ruleIds: string[] = []
  const userIds: string[] = []
  const ids = { draft: '', published: '', engineer: '', auditor: '' }

  const userDoc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as {
      id: string
      collection: 'users'
    }

  const createRule = async <T extends { id: string }>(args: Parameters<Payload['create']>[0]): Promise<T> => {
    const doc = (await payload.create(args)) as unknown as T
    ruleIds.push(String(doc.id))
    return doc
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    for (const [key, role] of [
      ['engineer', 'engineer'],
      ['auditor', 'auditor'],
    ] as const) {
      const user = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, password: 'TestPassword123!', role: await roleId(payload, role), status: 'active', _verified: true } as never,
        overrideAccess: true,
      })
      userIds.push(user.id)
      ids[key] = user.id
    }
    for (const key of ['draft', 'published'] as const) {
      const version = await payload.create({
        collection: 'rule-versions',
        data: { versionCode: `${marker}-${key}`, status: 'draft', hash: `${marker}-${key}` },
        overrideAccess: true,
      })
      versionIds.push(version.id)
      ids[key] = version.id
    }
    // 已发布版本：三类规则各放一条才能过发布门槛；发布但不让它成为运行采用的版本（见 publishRuleVersionQuietly）
    await createRule({
      collection: 'classification-rules',
      data: { ruleVersion: ids.published, name: '电阻', priority: 100, conditions: { keyword: '电阻' }, outputs: { category: '电阻' }, enabled: true },
      overrideAccess: true,
    })
    await createRule({
      collection: 'package-rules',
      data: { ruleVersion: ids.published, normalizedPackage: '0603', aliases: [], priority: 100, enabled: true },
      overrideAccess: true,
    })
    await createRule({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.published, name: '容值标准化', pattern: '\\d+[NU]\\d', flags: 'i', targetField: '容值标准化', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    await publishRuleVersionQuietly(payload, ids.published)
  })

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删：先删审计（操作人外键指向账号），再删规则、账号；
    // 已发布的版本不能经接口删除，连同它的规则一起用 SQL 清
    const pool = getDbPool()
    const tables = ['classification_rules', 'package_rules', 'regex_patterns']
    const ruleIdRows: Array<{ id: string }> = []
    for (const table of tables) {
      ruleIdRows.push(...(await pool.query<{ id: string }>(`SELECT id FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [versionIds])).rows)
    }
    const targets = [...versionIds, ...ruleIds, ...ruleIdRows.map((row) => row.id)]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, [...targets, ...userIds]])
    for (const table of tables) {
      await pool.query(`DELETE FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [versionIds])
    }
    await pool.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [versionIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
  })

  it('目标字段跟随名称，同版本内同名同表达式只留一条，创建后不能改规则版本', async () => {
    const engineer = await userDoc(ids.engineer)
    const created = await createRule<{ id: string; targetField: string; ruleVersion: unknown }>({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.draft, name: '阻值标准化', pattern: '\\d+(R|K|M)\\d?', flags: 'i', extractType: 'resistance', priority: 100 } as never,
      overrideAccess: false,
      user: engineer,
    })
    expect(created.targetField).toBe('阻值标准化')

    // 改名称时目标字段跟着改
    const renamed = await payload.update({ collection: 'regex-patterns', id: created.id, data: { name: '阻值归一' } as never, overrideAccess: false, user: engineer })
    expect(renamed.targetField).toBe('阻值归一')

    await expect(
      payload.create({
        collection: 'regex-patterns',
        data: { ruleVersion: ids.draft, name: '阻值归一', pattern: '\\d+(R|K|M)\\d?', flags: 'i', extractType: 'resistance' } as never,
        overrideAccess: false,
        user: engineer,
      }),
    ).rejects.toMatchObject({ status: 422, message: '该版本下已存在同名同表达式的算子。' })

    const other = await createRule<{ id: string }>({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.draft, name: '耐压标准化', pattern: '\\d+V', flags: 'i', extractType: 'voltage' } as never,
      overrideAccess: false,
      user: engineer,
    })
    await expect(
      payload.update({ collection: 'regex-patterns', id: other.id, data: { ruleVersion: ids.published } as never, overrideAccess: false, user: engineer }),
    ).rejects.toMatchObject({ status: 422, message: '算子创建后不能改规则版本：要在别的版本里使用，请到那个版本的草稿里新建。' })
  })

  it('已发布版本里的算子只读：访问控制直接判不可写、不可删', async () => {
    const engineer = await userDoc(ids.engineer)
    const locked = (await payload.find({ collection: 'regex-patterns', where: { ruleVersion: { equals: ids.published } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]
    await expect(
      payload.update({ collection: 'regex-patterns', id: locked.id, data: { enabled: false } as never, overrideAccess: false, user: engineer }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(payload.delete({ collection: 'regex-patterns', id: locked.id, overrideAccess: false, user: engineer })).rejects.toMatchObject({ status: 403 })
    // 往已发布的版本里加算子也不行，原因说明是哪一条规则
    await expect(
      payload.create({
        collection: 'regex-patterns',
        data: { ruleVersion: ids.published, name: '新算子', pattern: 'x', flags: 'i', extractType: 'regex' } as never,
        overrideAccess: false,
        user: engineer,
      }),
    ).rejects.toMatchObject({ status: 422, message: '已发布或已归档规则不可原地修改，请复制为新草稿版本。' })
  })

  // 后台界面是英文时，拒绝原因也是英文：钩子按请求上下文里的后台语言取词（后台的表单保存走 Payload 的 REST，带着这个语言）
  it('拒绝原因跟随后台界面的语言', async () => {
    const engineer = await userDoc(ids.engineer)
    // 每次调用新建一个请求对象：Payload 会在本地调用时往传入的 req 上写 user 等字段，复用同一个对象会带上上一次调用的身份
    const inEnglish = () => ({ i18n: { language: 'en', t: (key: string) => key } }) as never
    await expect(
      payload.create({
        collection: 'regex-patterns',
        data: { ruleVersion: ids.published, name: 'New operator', pattern: 'x', flags: 'i', extractType: 'regex' } as never,
        overrideAccess: false,
        user: engineer,
        req: inEnglish(),
      }),
    ).rejects.toMatchObject({ status: 422, message: 'Published or archived rules are locked. Copy the version as a new draft to edit.' })

    const data = { ruleVersion: ids.draft, name: 'Locale check', pattern: 'x', flags: 'i', extractType: 'regex' } as never
    await createRule({ collection: 'regex-patterns', data, overrideAccess: true, req: inEnglish() })
    await expect(
      payload.create({ collection: 'regex-patterns', data, overrideAccess: true, req: inEnglish() }),
    ).rejects.toMatchObject({ status: 422, message: 'An operator with the same name and expression already exists in this version.' })
  })

  it('只读审计员不能写算子；合并草稿时来源之间同名同表达式的算子照常复制', async () => {
    const auditor = await userDoc(ids.auditor)
    await expect(
      payload.create({
        collection: 'regex-patterns',
        data: { ruleVersion: ids.draft, name: '越权', pattern: 'x', flags: 'i', extractType: 'regex' } as never,
        overrideAccess: false,
        user: auditor,
      }),
    ).rejects.toMatchObject({ status: 403 })

    // 两个来源版本里各有一个同名同表达式的算子（只是提取类型不同，复制时不会被去重）：合并出的草稿里两个都要在
    const left = await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-left`, status: 'draft', hash: `${marker}-left` }, overrideAccess: true })
    const right = await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-right`, status: 'draft', hash: `${marker}-right` }, overrideAccess: true })
    versionIds.push(left.id, right.id)
    for (const [version, extractType] of [
      [left, 'voltage'],
      [right, 'current'],
    ] as const) {
      await createRule({
        collection: 'regex-patterns',
        data: { ruleVersion: version.id, name: '数值提取', pattern: '\\d+(?:\\.\\d+)?', flags: 'i', targetField: '数值提取', extractType, priority: 100, enabled: true },
        overrideAccess: true,
      })
    }
    const merged = await createDraftFromVersions(payload, { sourceVersionIds: [left.id, right.id] })
    versionIds.push(merged.id)
    const copied = await payload.find({ collection: 'regex-patterns', where: { ruleVersion: { equals: merged.id } }, limit: 10, depth: 0, overrideAccess: true })
    expect(copied.totalDocs).toBe(2)
    ruleIds.push(...copied.docs.map((doc) => String(doc.id)))
  })
})
