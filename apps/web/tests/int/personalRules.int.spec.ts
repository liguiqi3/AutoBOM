// @vitest-environment node
import { extractParameterHints } from '@autobom/importers/shared/param-extract'

import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { loadPersonalPatterns } from '@/modules/matching/services/parameterPatterns'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 个人正则规则（真实数据库 + 集合钩子，PRD §7.x / §9.4）：
// 归属与适用客户的访问控制、保存前的编译与回溯实测、加载器的筛选口径、删除账号时连带清理
describe('个人正则规则', () => {
  let payload: Payload
  const marker = `int-pr-${Date.now().toString(36)}`
  const ids = { customerA: '', customerB: '', owner: '', other: '', auditor: '', staff: '' }
  const ruleIds: string[] = []
  const temporaryUserIds: string[] = []

  const userDoc = async (id: string) => ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const })

  beforeAll(async () => {
    payload = await getPayload({ config })
    for (const [key, suffix] of [
      ['customerA', 'A'],
      ['customerB', 'B'],
    ] as const) {
      const customer = await payload.create({
        collection: 'customers',
        data: { name: `${marker}-${suffix}`, code: `${marker}-${suffix}`, status: 'active' } as never,
        overrideAccess: true,
      })
      ids[key] = customer.id
    }
    for (const [key, role, customers] of [
      ['owner', 'user', [ids.customerA]],
      ['other', 'user', [ids.customerB]],
      ['auditor', 'auditor', []],
      ['staff', 'engineer', []],
    ] as const) {
      const user = await payload.create({
        collection: 'users',
        data: {
          email: `${marker}-${key}@autobom.test`,
          password: 'TestPassword123!',
          role: await roleId(payload, role),
          status: 'active',
          _verified: true,
          accessibleCustomers: [...customers],
        } as never,
        overrideAccess: true,
      })
      ids[key] = user.id
    }
  })

  afterAll(async () => {
    // 只清理本用例创建的数据：先删审计（操作人外键指向账号），再删规则、账号、客户
    const userIds = [ids.owner, ids.other, ids.auditor, ids.staff, ...temporaryUserIds]
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
      userIds,
      [...ruleIds, ...userIds, ids.customerA, ids.customerB],
    ])
    await pool.query('DELETE FROM user_regex_rules WHERE owner_id = ANY($1::uuid[])', [userIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customerA, ids.customerB]])
  })

  const createAs = (user: { id: string }, data: Record<string, unknown>) =>
    payload.create({ collection: 'user-regex-rules', data: data as never, overrideAccess: false, user }).then((doc) => String(doc.id))

  it('归属人可以新建规则；别人不能替他新建，只能维护自己的', async () => {
    const owner = await userDoc(ids.owner)
    const other = await userDoc(ids.other)
    const ruleId = await createAs(owner, { name: '电阻阻值标准化', pattern: '\\d+(R|K)\\d?', priority: 10 })
    ruleIds.push(ruleId)

    await expect(createAs(other, { name: '越权', pattern: 'x', owner: ids.owner })).rejects.toThrow('只能维护自己的规则')
    // 读不到别人的规则
    const visible = await payload.find({ collection: 'user-regex-rules', where: { id: { equals: ruleId } }, overrideAccess: false, user: other })
    expect(visible.totalDocs).toBe(0)
    await expect(payload.findByID({ collection: 'user-regex-rules', id: ruleId, overrideAccess: false, user: other })).rejects.toThrow()
  })

  it('非管理人员只能把规则限定在自己客户范围内的客户', async () => {
    const owner = await userDoc(ids.owner)
    await expect(createAs(owner, { name: '电阻阻值标准化', pattern: 'x', applicableCustomers: [ids.customerB] })).rejects.toThrow(
      '只能选择自己客户范围内的客户',
    )
    const scoped = await createAs(owner, { name: '电阻阻值标准化-限A', pattern: '10K', applicableCustomers: [ids.customerA], priority: 5 })
    ruleIds.push(scoped)
  })

  it('管理人员可以替别人维护规则', async () => {
    const staff = await userDoc(ids.staff)
    const ruleId = await createAs(staff, { name: '电容容量标准化', pattern: 'x', owner: ids.other, priority: 20 })
    ruleIds.push(ruleId)
    const doc = await payload.findByID({ collection: 'user-regex-rules', id: ruleId, depth: 0, overrideAccess: true })
    expect(String(doc.owner)).toBe(ids.other)
    await payload.update({ collection: 'user-regex-rules', id: ruleId, data: { priority: 21 }, overrideAccess: false, user: staff })
  })

  it('只读审计员只读：不能新建、修改或删除', async () => {
    const auditor = await userDoc(ids.auditor)
    await expect(createAs(auditor, { name: '审计员规则', pattern: 'x' })).rejects.toThrow()
    await expect(
      payload.update({ collection: 'user-regex-rules', id: ruleIds[0], data: { priority: 99 }, overrideAccess: false, user: auditor }),
    ).rejects.toThrow()
    await expect(payload.delete({ collection: 'user-regex-rules', id: ruleIds[0], overrideAccess: false, user: auditor })).rejects.toThrow()
    const visible = await payload.find({ collection: 'user-regex-rules', where: { owner: { equals: ids.owner } }, overrideAccess: false, user: auditor })
    expect(visible.totalDocs).toBe(2)
  })

  it('保存前做编译与回溯实测：语法错误、严重回溯的表达式都被拒绝', async () => {
    const owner = await userDoc(ids.owner)
    await expect(createAs(owner, { name: '电阻阻值标准化', pattern: '(unclosed' })).rejects.toThrow('正则表达式无法编译')
    await expect(createAs(owner, { name: '电阻阻值标准化', pattern: '(a+)+$' })).rejects.toThrow('存在严重回溯')
    await expect(createAs(owner, { name: '', pattern: 'ok' })).rejects.toThrow('算子名称不能为空')
    await expect(createAs(owner, { name: '电阻阻值标准化', pattern: 'ok', flags: 'q' })).rejects.toThrow('flags')
    // 只改优先级或启停不触发实测：既有规则里可能有今天才被判定为慢的表达式
    await payload.update({ collection: 'user-regex-rules', id: ruleIds[0], data: { priority: 11 }, overrideAccess: false, user: owner })
  })

  it('加载器只返回该用户为该客户启用的规则：限定客户的按客户匹配，未限定的对任何客户生效', async () => {
    const owner = await userDoc(ids.owner)
    const disabled = await createAs(owner, { name: '电阻阻值标准化-停用', pattern: 'x', enabled: false, priority: 1 })
    ruleIds.push(disabled)
    // another 用户的规则不该混进来
    await expect(loadPersonalPatterns(payload, { ownerId: ids.owner, customerId: ids.customerA })).resolves.toEqual([
      expect.objectContaining({ id: ruleIds[1], name: '电阻阻值标准化-限A', customers: [ids.customerA] }),
      expect.objectContaining({ id: ruleIds[0], name: '电阻阻值标准化', customers: [] }),
    ])
    await expect(loadPersonalPatterns(payload, { ownerId: ids.owner, customerId: ids.customerB })).resolves.toEqual([
      expect.objectContaining({ id: ruleIds[0] }),
    ])
    // 另一个用户：只有工程师替他建的那条（未限定客户），不会混进 owner 的规则
    await expect(loadPersonalPatterns(payload, { ownerId: ids.other, customerId: ids.customerA })).resolves.toEqual([
      expect.objectContaining({ id: ruleIds[2], name: '电容容量标准化' }),
    ])
  })

  it('同一类参数先写的规则先生效：个人规则排在共享算子之前', async () => {
    // 导入器与预览共用同一份实现：这里直接用导入器的提取函数验证「数组里靠前的规则优先」
    const first = { name: '工作温度范围', pattern: '\\d+~\\+\\d+℃', flags: 'i' }
    const second = { name: '工作温度-其它写法', pattern: '工作温度\\s+\\d', flags: 'i' }
    const text = '工作温度 0~+85℃'
    const hints = (patterns: Array<{ name: string; pattern: string; flags: string }>) =>
      (extractParameterHints({ text, patterns }) as Record<string, string | undefined>).operatingTemperature
    expect(hints([first, second])).toBe('0~+85℃')
    expect(hints([second, first])).toBe('工作温度 0')
    expect(hints([])).toBeUndefined()
  })

  it('删除账号时连带删除其个人规则', async () => {
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}-temp@autobom.test`, password: 'TestPassword123!', role: await roleId(payload, 'user'), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    temporaryUserIds.push(user.id)
    const ruleId = await createAs(await userDoc(user.id), { name: '临时规则', pattern: 'x' })
    ruleIds.push(ruleId)
    await payload.delete({ collection: 'users', id: user.id, overrideAccess: true })
    expect(await payload.findByID({ collection: 'user-regex-rules', id: ruleId, overrideAccess: true }).catch(() => null)).toBeNull()
  })
})
