// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getDbPool } from '../../src/lib/db/pool'
import { getPayloadClient } from '../../src/lib/payload'
import { encryptSecret } from '../../src/lib/security/secretBox'
import {
  completeSsoLogin,
  hasOtherSignInMethods,
  linkSsoIdentityToUser,
  listPublicSsoProviders,
  listSsoIdentitiesForUser,
  resolveEnabledSsoProvider,
  SSO_INTERNAL_SECRET_WRITE,
  unlinkSsoIdentity,
} from '../../src/modules/identity'
import { roleId } from '../helpers/roles'

// 后台配置的那几家（sso-providers / sso-identities）的账号关联与权限矩阵（2026-12-19）：
// 完整的授权流程由协议层用例与端到端用例覆盖；这里对着真库核对：
//   1. 外部身份精确命中（第二次登录认 (providerSlug, subject) 的唯一索引）；
//   2. linkByEmail 开 / 关时按邮箱关联的放行与拒绝（拒绝的措辞不透露邮箱有没有账号）；
//   3. autoProvision 建号：未验证邮箱建出来的账号不标已验证；
//   4. 解除关联：只剩这一种登录方式时拒、有口令时放行、别人的关联回 404；
//   5. 密钥加密入库后读不出明文（集合的读出口只有密文，且读接口一律不给）；
//   6. sso.manage 权限矩阵：只有这一个权限点的角色能建 / 改 / 删提供方，无关权限点的账号一律 403；
//   7. 外部提交密钥（后台表单与 REST 走的路径，不带内部写入标记）：明文加密入库且解得开、
//      留空旧密文不动、换密钥真的换、伪造的密文被剥掉；
//   8. autoProvision 开、linkByEmail 关：已验证邮箱撞上已有账号回「尚未注册」403，不建号。
// 用例自建的记录全部按 ID 清理，不碰库里已有的数据

const PASSWORD = 'TestPassword123!'
type Payload = Awaited<ReturnType<typeof getPayloadClient>>

describe('企业登录（后台配置的提供方）：账号关联、解绑与 sso.manage 权限矩阵', () => {
  const marker = `sso19-${randomBytes(4).toString('hex')}`
  const providerIds: string[] = []
  const userIds: string[] = []
  const roleIds: string[] = []
  let payload: Payload
  let appSecret: string
  let userRoleId: string

  const createProvider = async (overrides: Record<string, unknown>): Promise<{ id: string }> => {
    const created = await payload.create({
      collection: 'sso-providers',
      data: {
        name: 'ACME 通行证',
        nameEn: 'ACME Pass',
        slug: marker,
        kind: 'oauth2',
        enabled: true,
        loginOrder: 10,
        clientId: 'client-1',
        authorizationEndpoint: 'https://sso.acme.example/authorize',
        tokenEndpoint: 'https://sso.acme.example/token',
        userinfoEndpoint: 'https://sso.acme.example/userinfo',
        subjectField: 'sub',
        ...overrides,
      } as never,
      overrideAccess: true,
      context: { [SSO_INTERNAL_SECRET_WRITE]: true },
    })
    providerIds.push(String(created.id))
    return created as unknown as { id: string }
  }

  beforeAll(async () => {
    payload = await getPayloadClient()
    appSecret = payload.secret || process.env.PAYLOAD_SECRET || ''
    userRoleId = await roleId(payload, 'user')
    // 一家启用中的 oauth2 提供方（client_secret_basic、subject 字段映射 sub）
    await createProvider({
      clientSecretEncrypted: encryptSecret('oauth2-secret', appSecret, 'sso-client-v1'),
    })
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    if (providerIds.length > 0) {
      await pool.query('DELETE FROM sso_providers WHERE id = ANY($1::uuid[])', [providerIds])
    }
    if (userIds.length > 0) {
      await pool.query('DELETE FROM sso_identities WHERE user_id = ANY($1::uuid[])', [userIds])
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, userIds])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    }
    if (roleIds.length > 0) {
      await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [roleIds])
    }
  })

  it('第一次登录按已验证邮箱补绑已有账号，第二次按外部身份精确命中；补绑的 (providerSlug, subject) 唯一', async () => {
    const email = `${marker}-link@autobom.test`
    const created = await payload.create({
      collection: 'users',
      data: {
        email,
        username: `${marker}_link`,
        password: PASSWORD,
        role: userRoleId,
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    userIds.push(String(created.id))
    const provider = { linkByEmail: true, autoProvision: false, allowUnverifiedEmailProvision: false }

    // 第一次：按已验证邮箱找到已有账号并补绑 sso_identities
    const first = await completeSsoLogin(
      payload,
      { providerSlug: marker, subject: `sub-${marker}`, email, emailVerified: true, name: 'Link User' },
      { provider },
    )
    expect(first.user.id).toBe(String(created.id))
    const identities = await listSsoIdentitiesForUser(payload, String(created.id))
    expect(identities).toHaveLength(1)
    expect(identities[0]).toMatchObject({ providerSlug: marker, subject: `sub-${marker}`, providerName: 'ACME 通行证' })

    // 第二次：不经邮箱，直接按 (providerSlug, subject) 命中
    const second = await completeSsoLogin(
      payload,
      { providerSlug: marker, subject: `sub-${marker}`, email: null, emailVerified: false },
      { provider },
    )
    expect(second.user.id).toBe(String(created.id))
    expect((await listSsoIdentitiesForUser(payload, String(created.id))).map((row) => row.subject)).toEqual([`sub-${marker}`])

    // 没验证的邮箱（同一个人填了别名）不允许按邮箱关联：linkByEmail 关着时回「尚未注册」，不透露有没有账号
    await expect(
      completeSsoLogin(
        payload,
        { providerSlug: marker, subject: `sub-other-${marker}`, email, emailVerified: false },
        { provider: { linkByEmail: false, autoProvision: false, allowUnverifiedEmailProvision: false } },
      ),
    ).rejects.toMatchObject({ status: 403 })
  })

  it('linkByEmail 关着时，已验证邮箱也不能关联（回「尚未注册」那句）；开了才补绑', async () => {
    const email = `${marker}-gate@autobom.test`
    const created = await payload.create({
      collection: 'users',
      data: {
        email,
        username: `${marker}_gate`,
        password: PASSWORD,
        role: userRoleId,
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    userIds.push(String(created.id))
    const noLink = { linkByEmail: false, autoProvision: false, allowUnverifiedEmailProvision: false }
    // 已验证 + linkByEmail 关：关联不上、也不建号 → 「尚未注册」（不透露这个邮箱有没有账号）
    await expect(
      completeSsoLogin(payload, { providerSlug: marker, subject: `sub-gate-${marker}`, email, emailVerified: true }, { provider: noLink }),
    ).rejects.toMatchObject({ status: 403 })
    // 打开 linkByEmail：同一封已验证邮箱补绑成功
    const linked = await completeSsoLogin(payload, { providerSlug: marker, subject: `sub-gate-${marker}`, email, emailVerified: true }, {
      provider: { ...noLink, linkByEmail: true },
    })
    expect(linked.user.id).toBe(String(created.id))
  })

  it('autoProvision 建号：未验证邮箱建出来的账号不标「邮箱已验证」；同邮箱已有账号时回「尚未注册」不建', async () => {
    const provision = { linkByEmail: true, autoProvision: true, allowUnverifiedEmailProvision: true, defaultRoleId: userRoleId }
    // 没验证的邮箱 → 新账号 _verified=false（不能用「找回密码」把口令改到别人手里）
    const email = `${marker}-prov@autobom.test`
    const provisioned = await completeSsoLogin(payload, { providerSlug: marker, subject: `sub-prov-${marker}`, email, emailVerified: false }, { provider: provision })
    userIds.push(provisioned.user.id)
    const fresh = await payload.findByID({ collection: 'users', id: provisioned.user.id, depth: 0, overrideAccess: true })
    expect(fresh._verified).toBe(false)
    expect(fresh.status).toBe('active')
    expect((await listSsoIdentitiesForUser(payload, provisioned.user.id)).map((row) => row.subject)).toEqual([`sub-prov-${marker}`])
    // 同邮箱再从另一家「提供方」来一次（subject 不同）：不建新号、不绑旧号 → 「尚未注册」
    await expect(
      completeSsoLogin(payload, { providerSlug: marker, subject: `sub-prov2-${marker}`, email, emailVerified: false }, { provider: provision }),
    ).rejects.toMatchObject({ status: 403 })
    // 已验证的邮箱照常建号并标已验证
    const verifiedEmail = `${marker}-prov-ok@autobom.test`
    const okProvisioned = await completeSsoLogin(payload, { providerSlug: marker, subject: `sub-prov3-${marker}`, email: verifiedEmail, emailVerified: true }, { provider: provision })
    userIds.push(okProvisioned.user.id)
    const okUser = await payload.findByID({ collection: 'users', id: okProvisioned.user.id, depth: 0, overrideAccess: true })
    expect(okUser._verified).toBe(true)
  })

  it('autoProvision 开、linkByEmail 关：已验证邮箱撞上已有账号回「尚未注册」，不建号；没撞上的照常建号', async () => {
    const email = `${marker}-busy@autobom.test`
    const existing = await payload.create({
      collection: 'users',
      data: { email, username: `${marker}_busy`, password: PASSWORD, role: userRoleId, status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(existing.id))
    // 已验证 + linkByEmail 关（通用的默认值）+ autoProvision 开：走到建号前先按邮箱预查，
    // 回「尚未注册」403——不是撞 users.email 唯一约束后的 Payload 400
    const provision = { linkByEmail: false, autoProvision: true, allowUnverifiedEmailProvision: false, defaultRoleId: userRoleId }
    await expect(
      completeSsoLogin(payload, { providerSlug: marker, subject: `sub-busy-${marker}`, email, emailVerified: true }, { provider: provision }),
    ).rejects.toMatchObject({ status: 403, message: '该企业单点登录账号尚未在 AutoBOM 注册，请联系管理员开通。' })
    // 撞号的那次没有写库：这个 subject 名下没有任何关联，也没有多出一个同邮箱的账号
    const pool = getDbPool()
    const rows = await pool.query('SELECT user_id FROM sso_identities WHERE provider_slug = $1 AND subject = $2', [marker, `sub-busy-${marker}`])
    expect(rows.rows).toHaveLength(0)
    // 没撞上的（库里没有这个邮箱）照常建号并标已验证
    const freshEmail = `${marker}-fresh@autobom.test`
    const provisioned = await completeSsoLogin(payload, { providerSlug: marker, subject: `sub-fresh-${marker}`, email: freshEmail, emailVerified: true }, { provider: provision })
    userIds.push(provisioned.user.id)
    expect((await payload.findByID({ collection: 'users', id: provisioned.user.id, depth: 0, overrideAccess: true }))._verified).toBe(true)
  })

  it('解除关联：只剩这一种登录方式拒；登记过口令放行；别人的关联回 404；公开清单只回四个字段', async () => {
    const email = `${marker}-unlink@autobom.test`
    const created = await payload.create({
      collection: 'users',
      data: {
        email,
        // 企业登录自动建号的形状：Payload 必须给一个口令（服务层给的是随机的），authMethods 只剩企业登录这一种——
        // 「别的登录办法」按 authMethods 认（随机口令不算数，未验证邮箱也走不了找回密码）
        password: PASSWORD,
        username: `${marker}_unlink`,
        role: userRoleId,
        status: 'active',
        _verified: true,
        authMethods: ['oidc'],
      },
      overrideAccess: true,
    })
    userIds.push(String(created.id))
    const identity = await completeSsoLogin(payload, { providerSlug: marker, subject: `sub-unlink-${marker}`, email, emailVerified: true }, {
      provider: { linkByEmail: true, autoProvision: false, allowUnverifiedEmailProvision: false },
    })
    const rows = await listSsoIdentitiesForUser(payload, String(created.id))
    expect(rows).toHaveLength(1)
    const actor = await payload.findByID({ collection: 'users', id: String(created.id), depth: 0, overrideAccess: true })
    // 只剩这一种登录方式（authMethods 里没有密码类或验证码类的取值、没有内置 oidc、也没有其余关联）→ 拒
    expect(await hasOtherSignInMethods(payload, String(created.id), rows[0]!.id)).toBe(false)
    await expect(unlinkSsoIdentity(payload, { actor: actor as never, identityId: rows[0]!.id })).rejects.toMatchObject({ status: 400 })
    // 本人显式登记过口令（authMethods 带 email_password）之后放行——服务里不看 hash 列（随机口令不是可用的登录办法）
    const pool = getDbPool()
    await pool.query(
      `INSERT INTO users_auth_methods ("order", "parent_id", "value")
       SELECT COALESCE(MAX(m."order"), -1) + 1, $1, 'email_password'
         FROM users_auth_methods m
        WHERE m.parent_id = $1`,
      [String(created.id)],
    )
    expect(await hasOtherSignInMethods(payload, String(created.id), rows[0]!.id)).toBe(true)
    const unlinked = await unlinkSsoIdentity(payload, { actor: actor as never, identityId: rows[0]!.id })
    expect(unlinked.unlinkedId).toBe(rows[0]!.id)
    expect(await listSsoIdentitiesForUser(payload, String(created.id))).toHaveLength(0)
    // 别人的关联与不存在的 ID 同一句 404（不透露存在性）
    const outsider = await payload.findByID({ collection: 'users', id: String(userIds[0]), depth: 0, overrideAccess: true })
    await expect(unlinkSsoIdentity(payload, { actor: outsider as never, identityId: randomBytes(16).toString('hex') })).rejects.toMatchObject({ status: 404 })
    // 公开清单：只有 slug、两种语言的名称与类型，不带端点与密钥
    const providers = await listPublicSsoProviders(payload)
    const mine = providers.find((provider) => provider.slug === marker)
    expect(mine).toEqual({ slug: marker, name: 'ACME 通行证', nameEn: 'ACME Pass', kind: 'oauth2' })
    // 解过绑的会话对象在补绑一次之后仍按外部身份命中（这一行的 last_login_at 会被刷新）
    void identity
  })

  it('密钥加密入库：运行时解析拿到解密后的秘密；集合文档上只有密文，读不出明文', async () => {
    const provider = await resolveEnabledSsoProvider(payload, marker)
    expect(provider).not.toBeNull()
    expect(provider?.clientSecret).toBe('oauth2-secret')
    expect(provider?.mapping.subject).toBe('sub')
    // 集合文档（带 overrideAccess 的本地读也一样）只有密文字段，明文字段不在
    const found = await payload.find({ collection: 'sso-providers', where: { slug: { equals: marker } }, limit: 1, depth: 0, overrideAccess: true })
    const doc = found.docs[0] as unknown as Record<string, unknown>
    expect(doc.clientSecret).toBeUndefined()
    expect(typeof doc.clientSecretEncrypted).toBe('string')
    expect(String(doc.clientSecretEncrypted)).not.toContain('oauth2-secret')
    // 停用的提供方解析不到（发起与回调都按 404 拒）
    await payload.update({ collection: 'sso-providers', id: String(doc.id), data: { enabled: false }, overrideAccess: true })
    expect(await resolveEnabledSsoProvider(payload, marker)).toBeNull()
    await payload.update({ collection: 'sso-providers', id: String(doc.id), data: { enabled: true }, overrideAccess: true })
  })

  it('外部提交密钥（不带内部写入标记，后台表单与 REST 走的路径）：明文加密入库且解得开；留空旧密文不动；伪造的密文被剥掉', async () => {
    const slug = `${marker}-ext`
    const docOf = async (): Promise<Record<string, unknown>> => {
      const found = await payload.find({ collection: 'sso-providers', where: { slug: { equals: slug } }, limit: 1, depth: 0, overrideAccess: true })
      return found.docs[0] as unknown as Record<string, unknown>
    }
    // 1. 提交明文建一家：密文由集合的钩子算出并落库，明文不落
    const created = await payload.create({
      collection: 'sso-providers',
      data: {
        name: '外部路径建的',
        nameEn: 'External',
        slug,
        kind: 'oauth2',
        enabled: true,
        clientId: 'client-ext',
        clientSecret: 'external-secret',
        authorizationEndpoint: 'https://sso.acme.example/authorize',
        tokenEndpoint: 'https://sso.acme.example/token',
        userinfoEndpoint: 'https://sso.acme.example/userinfo',
        subjectField: 'sub',
      } as never,
      overrideAccess: true,
    })
    providerIds.push(String(created.id))
    const resolved = await resolveEnabledSsoProvider(payload, slug)
    expect(resolved?.clientSecret).toBe('external-secret')
    let doc = await docOf()
    expect(doc.clientSecret).toBeUndefined()
    expect(typeof doc.clientSecretEncrypted).toBe('string')
    expect(String(doc.clientSecretEncrypted)).not.toContain('external-secret')

    // 2. 留空提交（只改名）：旧密文原样保留——「提交了才换、留空不动」
    await payload.update({ collection: 'sso-providers', id: String(created.id), data: { name: '外部路径改名' } as never, overrideAccess: true })
    expect((await resolveEnabledSsoProvider(payload, slug))?.clientSecret).toBe('external-secret')

    // 3. 提交新密钥：密文真的换掉（解出来是新明文）——轮换不能静默失效
    await payload.update({ collection: 'sso-providers', id: String(created.id), data: { clientSecret: 'rotated-secret' } as never, overrideAccess: true })
    expect((await resolveEnabledSsoProvider(payload, slug))?.clientSecret).toBe('rotated-secret')

    // 4. 不带明文、直接伪造密文字段：钩子把它剥掉——新建按「缺密钥」422 拒，更新保住库里的密文
    await expect(
      payload.create({
        collection: 'sso-providers',
        data: {
          name: '伪造密文',
          slug: `${marker}-forge`,
          kind: 'oauth2',
          clientId: 'c',
          clientSecretEncrypted: 'forged-cipher',
          authorizationEndpoint: 'https://sso.acme.example/authorize',
          tokenEndpoint: 'https://sso.acme.example/token',
          userinfoEndpoint: 'https://sso.acme.example/userinfo',
          subjectField: 'sub',
        } as never,
        overrideAccess: true,
      }),
    ).rejects.toMatchObject({ status: 422 })
    await payload.update({ collection: 'sso-providers', id: String(created.id), data: { clientSecretEncrypted: 'forged-cipher' } as never, overrideAccess: true })
    expect((await resolveEnabledSsoProvider(payload, slug))?.clientSecret).toBe('rotated-secret')
    doc = await docOf()
    expect(String(doc.clientSecretEncrypted)).not.toBe('forged-cipher')
  })

  it('sso.manage 权限矩阵：只有这一个权限点的角色能建 / 改 / 删提供方，无关权限点的账号一律 403', async () => {
    const ssoRole = await payload.create({
      collection: 'roles',
      data: {
        name: `sso-${marker}`,
        code: `sso_${marker.replace(/-/g, '_')}`,
        permissions: ['sso.manage'],
        dataScope: 'own',
        status: 'active',
      },
      overrideAccess: true,
    })
    roleIds.push(String(ssoRole.id))
    const ssoUser = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-sso@autobom.test`,
        username: `${marker}_sso`,
        password: PASSWORD,
        role: String(ssoRole.id),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    userIds.push(String(ssoUser.id))
    const plainUser = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-plain@autobom.test`,
        username: `${marker}_plain`,
        password: PASSWORD,
        role: userRoleId,
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    userIds.push(String(plainUser.id))
    // 有 sso.manage：建一家、改一家
    const created = await payload.create({
      collection: 'sso-providers',
      data: { name: '仅权限点的管理员建的', slug: `${marker}-b`, kind: 'oauth2', enabled: false, clientId: 'c', clientSecretEncrypted: encryptSecret('s', appSecret, 'sso-client-v1'), subjectField: 'sub', tokenEndpoint: 'https://t/token', authorizationEndpoint: 'https://t/authorize', userinfoEndpoint: 'https://t/u' } as never,
      overrideAccess: false,
      user: ssoUser as never,
      context: { [SSO_INTERNAL_SECRET_WRITE]: true },
    })
    providerIds.push(String(created.id))
    const updated = await payload.update({
      collection: 'sso-providers',
      id: String(created.id),
      data: { nameEn: 'Renamed' },
      overrideAccess: false,
      user: ssoUser as never,
    })
    expect(updated.nameEn).toBe('Renamed')
    // slug 建后不能改：同一个有权限的人也被拒（422）
    await expect(
      payload.update({ collection: 'sso-providers', id: String(created.id), data: { slug: `${marker}-c` }, overrideAccess: false, user: ssoUser as never }),
    ).rejects.toMatchObject({ status: 422 })
    // 只有无关权限点：读得到清单（admin.access 才进后台，普通用户读集合被拒）、写被拒（403）
    await expect(
      payload.create({ collection: 'sso-providers', data: { name: 'x', slug: `${marker}-d`, kind: 'oauth2', clientId: 'c' } as never, overrideAccess: false, user: plainUser as never }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      payload.delete({ collection: 'sso-providers', id: String(created.id), overrideAccess: false, user: plainUser as never }),
    ).rejects.toMatchObject({ status: 403 })
    // 有权限的人删：放行
    await payload.delete({ collection: 'sso-providers', id: String(created.id), overrideAccess: false, user: ssoUser as never })
    providerIds.pop()
    // 账号安全页的「关联这家企业账号」（回调里的绑定步骤，linkSsoIdentityToUser）：
    // 绑到发起的本人；同一对外部身份重复绑定原地返回；绑到别人的账号上 → 409（不透露绑给谁）
    const linked = await linkSsoIdentityToUser(payload, {
      userId: String(ssoUser.id),
      actorId: String(ssoUser.id),
      providerSlug: marker,
      subject: `sub-linkmode-${marker}`,
    })
    expect(linked).toEqual({ linked: true })
    const again = await linkSsoIdentityToUser(payload, {
      userId: String(ssoUser.id),
      actorId: String(ssoUser.id),
      providerSlug: marker,
      subject: `sub-linkmode-${marker}`,
    })
    expect(again).toEqual({ linked: true })
    await expect(
      linkSsoIdentityToUser(payload, {
        userId: String(plainUser.id),
        actorId: String(plainUser.id),
        providerSlug: marker,
        subject: `sub-linkmode-${marker}`,
      }),
    ).rejects.toMatchObject({ status: 409 })
    // 回调时登录的人换了（actorId 与发起时的 userId 对不上）→ 401，不往下走
    await expect(
      linkSsoIdentityToUser(payload, {
        userId: String(ssoUser.id),
        actorId: String(plainUser.id),
        providerSlug: marker,
        subject: `sub-linkmode-2-${marker}`,
      }),
    ).rejects.toMatchObject({ status: 401 })
  })
})
