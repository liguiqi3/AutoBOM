// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 真值表的录入口径（真实数据库 + 集合钩子）：
// 输入签名不直接录入，由客户、位号 RE、类别、封装生成；导入器直接写签名的路径不受影响；
// 客户编码缺省时按名称生成，带操作人新建客户时客户名不允许重复
describe('真值签名与客户编码', () => {
  let payload: Payload
  const marker = `int-truth-${Date.now().toString(36)}`
  const ids = { customer: '', engineer: '', auditor: '' }
  const truthIds: string[] = []
  const customerIds: string[] = []

  const userDoc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as {
      id: string
      collection: 'users'
    }

  // 走访问控制写入：与管理员、工程师在后台表单里保存是同一条路径
  const createAs = async (user: { id: string }, data: Record<string, unknown>) => {
    const doc = await payload.create({ collection: 'truth-records', data: data as never, overrideAccess: false, user })
    truthIds.push(String(doc.id))
    return doc
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    // 不带操作人地建客户：种子与迁移的口径，编码照传进来的写
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' } as never,
      overrideAccess: true,
    })
    ids.customer = customer.id
    customerIds.push(customer.id)
    for (const [key, role] of [
      ['engineer', 'engineer'],
      ['auditor', 'auditor'],
    ] as const) {
      const user = await payload.create({
        collection: 'users',
        data: {
          email: `${marker}-${key}@autobom.test`,
          password: 'TestPassword123!',
          role: await roleId(payload, role),
          status: 'active',
          _verified: true,
        } as never,
        overrideAccess: true,
      })
      ids[key] = user.id
    }
  })

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删：先删审计（操作人外键指向账号），再删真值、账号、客户
    const pool = getDbPool()
    const userIds = [ids.engineer, ids.auditor]
    const targets = [...truthIds, ...customerIds, ...userIds]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM truth_records WHERE id = ANY($1::uuid[])', [truthIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customerIds])
  })

  it('表单只提交位号 RE：签名由客户、位号、类别、封装生成，位号能从签名里读回来', async () => {
    const engineer = await userDoc(ids.engineer)
    const doc = await createAs(engineer, { customer: ids.customer, refdesPattern: '^R\\d+$', category: '电阻', package: '0603', notes: '首条' })
    expect(doc.inputSignature).toBe(`${marker}-A|^R\\d+$|电阻|0603`)
    expect(doc.refdesPattern).toBe('^R\\d+$')

    const readBack = await payload.findByID({ collection: 'truth-records', id: doc.id, depth: 0, overrideAccess: true })
    expect(readBack.refdesPattern).toBe('^R\\d+$')
    // 关系字段传的是 ID，读回来是展开后的对象：生成的签名用的是客户名称而不是 ID
    expect(readBack.inputSignature.startsWith(`${marker}-A|`)).toBe(true)
  })

  it('同签名的第二条被拒，并说明是哪一条', async () => {
    const engineer = await userDoc(ids.engineer)
    await expect(createAs(engineer, { customer: ids.customer, refdesPattern: '^R\\d+$', category: '电阻', package: '0603' })).rejects.toThrow(
      `已有相同签名的真值条目：${marker}-A|^R\\d+$|电阻|0603`,
    )
  })

  it('改类别、封装会重建签名；只改备注不重建', async () => {
    const engineer = await userDoc(ids.engineer)
    const doc = await createAs(engineer, { customer: ids.customer, refdesPattern: '^C\\d+$', category: '电容', package: '0402' })

    // 行内编辑的口径：改封装时带上位号
    const repackaged = await payload.update({
      collection: 'truth-records',
      id: doc.id,
      data: { refdesPattern: '^C\\d+$', package: '0805' } as never,
      overrideAccess: false,
      user: engineer,
    })
    expect(repackaged.inputSignature).toBe(`${marker}-A|^C\\d+$|电容|0805`)

    const noted = await payload.update({ collection: 'truth-records', id: doc.id, data: { notes: '只改备注' } as never, overrideAccess: false, user: engineer })
    expect(noted.inputSignature).toBe(`${marker}-A|^C\\d+$|电容|0805`)
    expect(noted.notes).toBe('只改备注')
  })

  it('缺客户、缺位号都被拒，并给出原因', async () => {
    const engineer = await userDoc(ids.engineer)
    await expect(createAs(engineer, { refdesPattern: '^X\\d+$' })).rejects.toThrow('请选择客户：真值必须归属到一个客户。')
    await expect(createAs(engineer, { customer: ids.customer, refdesPattern: '   ' })).rejects.toThrow('位号 RE 不能为空')
  })

  it('导入器的口径：直接写签名、不带位号字段时原样保存，同签名多条也放行', async () => {
    // 存量数据里有同签名多条的历史记录：导入不去重，这一条路径不能被表单的查重挡住
    for (const notes of ['导入一', '导入二']) {
      const doc = await payload.create({
        collection: 'truth-records',
        data: { customer: ids.customer, inputSignature: `${marker}-A|^IM\\d+$|导入类别`, category: '导入类别', notes } as never,
        overrideAccess: true,
      })
      truthIds.push(String(doc.id))
      expect(doc.inputSignature).toBe(`${marker}-A|^IM\\d+$|导入类别`)
      expect(doc.refdesPattern).toBe('^IM\\d+$')
    }
  })

  it('只读审计员不能写真值', async () => {
    const auditor = await userDoc(ids.auditor)
    await expect(createAs(auditor, { customer: ids.customer, refdesPattern: '^A\\d+$' })).rejects.toThrow()
    expect(truthIds.some((id) => id.length === 0)).toBe(false)
  })

  it('客户编码留空时按名称生成；带操作人新建时客户名不允许重复', async () => {
    const engineer = await userDoc(ids.engineer)
    const named = await payload.create({ collection: 'customers', data: { name: `${marker}-B` } as never, overrideAccess: false, user: engineer })
    customerIds.push(named.id)
    // 名称全是可打印的 ASCII：编码取大写原文
    expect(named.code).toBe(`${marker}-B`.toUpperCase())

    // 只差大小写的名字也算重复；报错里写的是库里那个客户的名字
    await expect(
      payload.create({ collection: 'customers', data: { name: `${marker}-b` } as never, overrideAccess: false, user: engineer }),
    ).rejects.toThrow(`客户已存在：${marker}-B`)
  })

  // 后台界面是英文时，拒绝原因也是英文：钩子按请求上下文里的后台语言取词（后台的表单保存走 Payload 的 REST，带着这个语言）
  it('拒绝原因跟随后台界面的语言', async () => {
    const engineer = await userDoc(ids.engineer)
    // 每次调用新建一个请求对象：Payload 会在本地调用时往传入的 req 上写 user 等字段，复用同一个对象会带上上一次调用的身份
    const inEnglish = () => ({ i18n: { language: 'en', t: (key: string) => key } }) as never
    // 期望被拒的写入先把结果拿回来再断言：万一真的写进去了（例如反向验证把规则改坏时），把 ID 记进清理清单，不给库里留垃圾
    const attempt = (run: () => Promise<unknown>) => run().then((doc) => doc, (error: unknown) => error)
    const created = (outcome: unknown): outcome is { id: string } =>
      outcome !== null && outcome !== undefined && typeof outcome === 'object' && 'id' in outcome

    const duplicate = await attempt(() =>
      payload.create({
        collection: 'truth-records',
        data: { customer: ids.customer, refdesPattern: '^R\\d+$', category: '电阻', package: '0603' } as never,
        overrideAccess: false,
        user: engineer,
        req: inEnglish(),
      }),
    )
    if (created(duplicate)) truthIds.push(String(duplicate.id))
    expect(duplicate).toMatchObject({ status: 422, message: `An entry with the same signature already exists: ${marker}-A|^R\\d+$|电阻|0603` })

    const withoutCustomer = await attempt(() =>
      payload.create({ collection: 'truth-records', data: { refdesPattern: '^X\\d+$' } as never, overrideAccess: false, user: engineer, req: inEnglish() }),
    )
    if (created(withoutCustomer)) truthIds.push(String(withoutCustomer.id))
    expect(withoutCustomer).toMatchObject({ status: 422, message: 'Choose a customer: a truth entry must belong to a customer.' })

    const sameName = await attempt(() =>
      payload.create({ collection: 'customers', data: { name: `${marker}-b` } as never, overrideAccess: false, user: engineer, req: inEnglish() }),
    )
    if (created(sameName)) customerIds.push(String(sameName.id))
    expect(sameName).toMatchObject({ status: 422, message: `Customer already exists: ${marker}-B` })
  })
})
