import type { CollectionAfterReadHook, CollectionBeforeChangeHook, CollectionBeforeValidateHook, CollectionConfig } from 'payload'
import { APIError } from 'payload'

import { allow } from '@/lib/access/policy'
import { encryptSecret } from '@/lib/security/secretBox'
import { L, N } from '@/lib/payload/labels'
import { translatorOf } from '@/i18n/language'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'

import {
  collectSsoProviderProblems,
  ssoSlugProblem,
  SSO_SIGNATURE_METHODS,
} from '../services/ssoProviderConfig'

// 企业登录提供方（sso-providers，产品需求 A.5 R7③）：后台里可以配多家，
//   oidc   走发现文档（含显式端点兜底），协议层复用 lib/security/oidc.ts 的 OIDC 全套（强制验签）
//   oauth2 授权码 + PKCE（S256），通用的授权 / 令牌 / 用户信息三个地址与字段映射
//   oauth1 RFC 5849 的 1.0a：临时令牌、HMAC-SHA1 或 RSA-SHA1 签名、取用户信息
//
// 密钥的存法：clientSecret 与 RSA 私钥用 secretBox（AES-256-GCM，密钥由应用秘密派生）加密入库，
// 表单上的是「只写」输入（access.read 为 false）：提交了才换、留空不动；后台与任何读接口都读不到明文与密文。
// 外部请求（后台表单、REST）不允许直接写密文字段——密文的写入只发生在下面的 beforeValidate 钩子里，
// 或带着 ssoInternalSecretWrite 标记的本地服务调用（req.context，外部请求伪造不出来）。
// create / update / delete 只给有「企业登录：管理」（sso.manage）权限点的人，并走审计（快照里剥掉全部秘密字段）。

const appEncryptionKey = (req: { payload?: { secret?: string } | undefined }): string => req.payload?.secret || process.env.PAYLOAD_SECRET || ''

// 服务层带这个标记的本地调用自带密文（密钥已加密好），钩子原样放行；其余请求一律按「外部提交」处理。
// 标记经 req.context 传递：它由本进程的代码设置，外部 HTTP 请求伪造不出来
export const SSO_INTERNAL_SECRET_WRITE = 'ssoInternalSecretWrite' as const

// 外部提交的密钥处理：只写输入（clientSecret / rsaPrivateKey）→ 加密进密文字段；输入框清空（留空）→ 沿用旧密文。
// 「提交了才换、留空不动」：只有没提交新明文时才把提交数据里的密文删掉——外部请求伪造的密文进不来，
// 数据库里的原值也不受影响（更新时钩子拿到的是提交的增量，不含旧密文，密文自然保持原值）；
// 提交了新明文时密文由这里算出并顶掉提交里的任何值，外部请求不允许直接写密文
const handleSecretInputs: CollectionBeforeValidateHook = ({ data, req, context }) => {
  const next = (data ?? {}) as Record<string, unknown>
  if ((context as { ssoInternalSecretWrite?: unknown } | undefined)?.ssoInternalSecretWrite === true) {
    // 服务层的本地写入：数据里已经是密文，原样放行
    delete next.clientSecret
    delete next.rsaPrivateKey
    return next
  }
  const key = appEncryptionKey(req)
  const clientSecret = typeof next.clientSecret === 'string' ? next.clientSecret.trim() : ''
  if (clientSecret !== '') next.clientSecretEncrypted = encryptSecret(clientSecret, key, 'sso-client-v1')
  else delete next.clientSecretEncrypted
  delete next.clientSecret
  const rsaPrivateKey = typeof next.rsaPrivateKey === 'string' ? next.rsaPrivateKey.trim() : ''
  if (rsaPrivateKey !== '') next.rsaPrivateKeyEncrypted = encryptSecret(rsaPrivateKey, key, 'sso-rsa-v1')
  else delete next.rsaPrivateKeyEncrypted
  delete next.rsaPrivateKey
  return next
}

// slug 规则与保留字、slug 创建后不能改、密钥是否齐全（RSA-SHA1 必须有私钥、basic/post 必须有客户端秘密）在这里拦下，
// 后台表单与 REST 都看得到原因（词典键按后台语言取词）。配置完整性逐条核对用 services/ssoProviderConfig 的纯函数
const guardProviderChanges: CollectionBeforeChangeHook = async ({ data, operation, originalDoc, req }) => {
  const next = data as Record<string, unknown>
  const t = translatorOf(req)
  const slugProblem = ssoSlugProblem(next.slug)
  if (slugProblem) throw new APIError(t(slugProblem.key, slugProblem.params), 422)
  if (operation === 'update' && originalDoc && String(originalDoc.slug) !== String(next.slug)) {
    throw new APIError(t('adm.sso.reason.slugLocked'), 422)
  }
  const problems = collectSsoProviderProblems(next, {
    // 与运行时同一开关：非生产放行本机回环的 http（用例里的假提供方）
    allowLoopbackHttp: process.env.NODE_ENV !== 'production',
    hasClientSecret: Boolean(next.clientSecretEncrypted) || Boolean((originalDoc as Record<string, unknown> | undefined)?.clientSecretEncrypted),
    hasRsaPrivateKey: Boolean(next.rsaPrivateKeyEncrypted) || Boolean((originalDoc as Record<string, unknown> | undefined)?.rsaPrivateKeyEncrypted),
  })
  // 一次只回第一条问题，免得把整份清单糊在表单顶上；其余问题改完一条再看下一条
  if (problems.length > 0) {
    const problem = problems[0]!
    throw new APIError(t(problem.key, problem.params), 422)
  }
  return data
}

// 读出口一律剥掉只写输入（双保险：字段级 access.read 已经删过一次，本地 overrideAccess 读取也看不到残留）
const stripSecretInputs: CollectionAfterReadHook = ({ doc }) => {
  const next = doc as Record<string, unknown>
  delete next.clientSecret
  delete next.rsaPrivateKey
  return doc
}

// 审计快照里剥掉全部秘密：密文也不留（审计日志对审计员开放，密文不该进快照；解密在服务层按需做）
const providerSnapshot = async (doc: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const { clientSecret, clientSecretEncrypted, rsaPrivateKey, rsaPrivateKeyEncrypted, ...rest } = doc
  void clientSecret
  void clientSecretEncrypted
  void rsaPrivateKey
  void rsaPrivateKeyEncrypted
  return rest
}

export const SsoProviders: CollectionConfig = {
  slug: 'sso-providers',
  labels: N('企业登录提供方', 'Enterprise SSO provider', 'Enterprise SSO providers'),
  defaultSort: 'loginOrder',
  admin: {
    useAsTitle: 'name',
    group: L('组织', 'Organization'),
    defaultColumns: ['slug', 'name', 'kind', 'enabled', 'lastLoginAt'],
    listSearchableFields: ['slug', 'name', 'nameEn'],
    description: L(
      '配置企业登录的提供方。标识 oidc 是环境变量配置的内置那一家保留的；这里的每一行是登录页上的一个「使用企业账号登录」按钮',
      'Configure enterprise sign-in providers. The slug oidc is reserved for the built-in provider configured via environment variables; each row is one "Sign in with" button on the sign-in page',
    ),
  },
  access: {
    read: allow('admin.access'),
    create: allow('sso.manage'),
    update: allow('sso.manage'),
    delete: allow('sso.manage'),
  },
  hooks: {
    beforeValidate: [handleSecretInputs],
    beforeChange: [guardProviderChanges],
    afterRead: [stripSecretInputs],
    afterChange: [auditAfterChange('security', 'sso-providers', providerSnapshot)],
    afterDelete: [auditAfterDelete('security', 'sso-providers', providerSnapshot)],
  },
  fields: [
    {
      name: 'name',
      label: L('名称', 'Name'),
      type: 'text',
      required: true,
      admin: { description: L('登录按钮上按界面语言显示的名称（中文界面用这一栏）', 'Shown on the sign-in button in the interface language (this column in Chinese)') },
    },
    {
      name: 'nameEn',
      label: L('英文名称', 'English name'),
      type: 'text',
      admin: { description: L('登录按钮在英文及其余语言界面下显示的名称；留空退回中文名', 'Shown on the sign-in button in the non-Chinese interface; falls back to the Chinese name') },
    },
    {
      name: 'slug',
      label: L('标识', 'Slug'),
      type: 'text',
      required: true,
      index: true,
      admin: { description: L('创建后不能修改；oidc 是内置那一家保留的', 'Cannot be changed after creation; oidc is reserved for the built-in provider') },
    },
    {
      name: 'kind',
      label: L('类型', 'Kind'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('OIDC（发现文档）', 'OIDC (discovery)'), value: 'oidc' },
        { label: L('OAuth 2（授权码 + PKCE）', 'OAuth 2 (authorization code + PKCE)'), value: 'oauth2' },
        { label: L('OAuth 1.0a', 'OAuth 1.0a'), value: 'oauth1' },
      ],
    },
    {
      name: 'enabled',
      label: L('启用', 'Enabled'),
      type: 'checkbox',
      defaultValue: false,
      index: true,
      admin: { description: L('只有启用的提供方才出现在登录页', 'Only enabled providers appear on the sign-in page') },
    },
    {
      name: 'loginOrder',
      label: L('登录顺序', 'Login order'),
      type: 'number',
      defaultValue: 100,
      admin: { description: L('登录页上按钮的先后顺序，小的在前', 'Order of the buttons on the sign-in page; lower first') },
    },
    {
      name: 'clientId',
      label: L('客户端标识', 'Client ID'),
      type: 'text',
      required: true,
      admin: { description: L('OAuth 1.0a 里是 Consumer Key', 'Consumer Key in OAuth 1.0a') },
    },
    {
      name: 'clientSecret',
      label: L('客户端密钥', 'Client secret'),
      type: 'text',
      access: { read: () => false },
      admin: {
        description: L(
          '只写：提交了才更换，留空保持不变（OAuth 1.0a 里是 Consumer Secret）。保存后连明文都读不到',
          'Write-only: replaced only when submitted, kept when left empty (Consumer Secret in OAuth 1.0a). Not readable afterwards, not even the plaintext',
        ),
        condition: (data) => {
          const kind = (data as { kind?: string }).kind
          const signatureMethod = (data as { signatureMethod?: string }).signatureMethod
          // RSA-SHA1 的签名用私钥，不需要客户端秘密：输入框只在其它的类型与签名方式下出现
          return kind !== 'oauth1' || signatureMethod !== 'RSA-SHA1'
        },
      },
    },
    {
      name: 'clientSecretEncrypted',
      label: L('客户端密钥（密文）', 'Client secret (encrypted)'),
      type: 'text',
      access: { read: () => false, update: () => false },
      admin: { hidden: true },
    },
    // ── oidc ──
    {
      name: 'issuerUrl',
      label: L('签发方地址', 'Issuer URL'),
      type: 'text',
      admin: {
        description: L('OIDC：走发现文档取端点与 JWKS；下面显式填了端点时优先用显式的', 'OIDC: endpoints and the JWKS URL come from discovery; explicit endpoints below take precedence'),
        condition: (data) => (data as { kind?: string }).kind === 'oidc',
      },
    },
    {
      name: 'jwksUri',
      label: L('JWKS 地址', 'JWKS URL'),
      type: 'text',
      admin: {
        description: L('OIDC：验签必需。发现文档给不出时必须在这里显式填写', 'OIDC: required for signature verification. Fill this in when discovery does not provide it'),
        condition: (data) => (data as { kind?: string }).kind === 'oidc',
      },
    },
    // ── oauth2 / oauth1 共用的授权与用户信息地址；oauth2 另有令牌地址，oauth1 另有临时与访问令牌地址 ──
    {
      name: 'authorizationEndpoint',
      label: L('授权地址', 'Authorization endpoint'),
      type: 'text',
      admin: { condition: (data) => (data as { kind?: string }).kind !== undefined },
    },
    {
      name: 'tokenEndpoint',
      label: L('令牌地址', 'Token endpoint'),
      type: 'text',
      admin: {
        description: L('OIDC：留空走发现文档', 'OIDC: leave empty to use discovery'),
        condition: (data) => (data as { kind?: string }).kind === 'oauth2' || (data as { kind?: string }).kind === 'oidc',
      },
    },
    {
      name: 'requestTokenEndpoint',
      label: L('临时令牌地址', 'Request token endpoint'),
      type: 'text',
      admin: {
        description: L('OAuth 1.0a：地址不带查询串——签名基串只含路径、查询串不参与签名，严格的提供方会对不上签名', 'OAuth 1.0a: use an address without a query string — the signature base string covers the path only, so query strings can break the signature with strict providers'),
        condition: (data) => (data as { kind?: string }).kind === 'oauth1',
      },
    },
    {
      name: 'accessTokenEndpoint',
      label: L('访问令牌地址', 'Access token endpoint'),
      type: 'text',
      admin: {
        description: L('OAuth 1.0a：地址不带查询串——签名基串只含路径、查询串不参与签名，严格的提供方会对不上签名', 'OAuth 1.0a: use an address without a query string — the signature base string covers the path only, so query strings can break the signature with strict providers'),
        condition: (data) => (data as { kind?: string }).kind === 'oauth1',
      },
    },
    {
      name: 'userinfoEndpoint',
      label: L('用户信息地址', 'User info endpoint'),
      type: 'text',
      admin: {
        description: L('OIDC：留空走发现文档', 'OIDC: leave empty to use discovery'),
        condition: (data) => (data as { kind?: string }).kind !== undefined,
      },
    },
    {
      name: 'scopes',
      label: L('授权范围', 'Scopes'),
      type: 'text',
      admin: {
        description: L('空格分隔。OAuth 2 默认 profile email；OIDC 默认 openid email profile', 'Space separated. OAuth 2 defaults to profile email; OIDC to openid email profile'),
        condition: (data) => (data as { kind?: string }).kind !== undefined,
      },
    },
    {
      name: 'tokenAuthMethod',
      label: L('令牌端点认证', 'Token endpoint auth'),
      type: 'select',
      defaultValue: 'basic',
      options: [
        { label: L('Basic 头（client_secret_basic）', 'Basic header (client_secret_basic)'), value: 'basic' },
        { label: L('表单（client_secret_post）', 'Form body (client_secret_post)'), value: 'post' },
      ],
      admin: {
        description: L('OIDC 留空时按发现文档的要求取，默认 Basic', 'OIDC: taken from discovery when left empty; defaults to Basic'),
        condition: (data) => (data as { kind?: string }).kind !== 'oauth1',
      },
    },
    {
      name: 'usePkce',
      label: L('使用 PKCE (S256)', 'Use PKCE (S256)'),
      type: 'checkbox',
      defaultValue: true,
      admin: {
        description: L('OAuth 2：授权码换令牌时带上 code_verifier / code_challenge（S256）', 'OAuth 2: send code_verifier / code_challenge (S256) with the token exchange'),
        condition: (data) => (data as { kind?: string }).kind === 'oauth2',
      },
    },
    {
      name: 'signatureMethod',
      label: L('签名方式', 'Signature method'),
      type: 'select',
      defaultValue: 'HMAC-SHA1',
      // 签名算法的写法各语言相同：这里不放多语言叫法，原样显示算法名
      options: SSO_SIGNATURE_METHODS.map((method) => ({ label: method, value: method })),
      admin: {
        description: L('OAuth 1.0a：只支持 HMAC-SHA1 与 RSA-SHA1；PLAINTEXT 一律不用', 'OAuth 1.0a: only HMAC-SHA1 and RSA-SHA1; PLAINTEXT is never used'),
        condition: (data) => (data as { kind?: string }).kind === 'oauth1',
      },
    },
    {
      name: 'rsaPrivateKey',
      label: L('RSA 私钥', 'RSA private key'),
      type: 'textarea',
      access: { read: () => false },
      admin: {
        description: L(
          '只写：签名方式是 RSA-SHA1 时必填；提交了才更换，留空保持不变。保存后连明文都读不到',
          'Write-only: required for RSA-SHA1 signatures; replaced only when submitted, kept when left empty. Not readable afterwards',
        ),
        condition: (data) => (data as { kind?: string }).kind === 'oauth1' && (data as { signatureMethod?: string }).signatureMethod === 'RSA-SHA1',
      },
    },
    {
      name: 'rsaPrivateKeyEncrypted',
      label: L('RSA 私钥（密文）', 'RSA private key (encrypted)'),
      type: 'text',
      access: { read: () => false, update: () => false },
      admin: { hidden: true },
    },
    // ── 账号归属的开关（三类共用） ──
    {
      name: 'linkByEmail',
      label: L('按邮箱关联已有账号', 'Link existing accounts by email'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: L(
          'OAuth 2 与 OAuth 1.0a 默认关：通用的用户信息没有「邮箱已验证」的规范声明，默认不拿邮箱关联已有账号。打开后还要用户信息里映射的已验证字段取到 true（或打开下一项）才关联',
          'Off by default for OAuth 2 and OAuth 1.0a: generic user info has no standardized "email verified" claim, so emails are not used for linking by default. When enabled, the mapped verified field must be true (or the next switch set) before linking',
        ),
        condition: (data) => (data as { kind?: string }).kind === 'oauth2' || (data as { kind?: string }).kind === 'oauth1',
      },
    },
    {
      name: 'trustEmail',
      label: L('邮箱一律当作已验证', 'Treat email as verified'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: L(
          '风险提示：打开后这家提供方给的邮箱一律按「已验证」对待（有的提供方不带已验证声明）。确认它不会让用户自填任意邮箱之后再打开，否则有人可能借此登进别人的账号',
          'Risk: when enabled, every email from this provider counts as verified (some providers do not carry the claim). Only enable it if the provider does not let users type arbitrary emails; otherwise someone could sign in to another person’s account',
        ),
        condition: (data) => (data as { kind?: string }).kind !== undefined,
      },
    },
    {
      name: 'autoProvision',
      label: L('自动建号', 'Auto provision'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: L('第一次登录、对不上任何账号时按这家提供方自动创建账号；关闭时回「尚未注册，请联系管理员」', 'Create an account on first sign-in when no account matches; when off the person is asked to contact an administrator'),
      },
    },
    {
      name: 'defaultRole',
      label: L('默认角色', 'Default role'),
      type: 'relationship',
      relationTo: 'roles',
      admin: {
        description: L('自动建号时赋予的角色；留空用内置的「普通用户」', 'The role assigned to auto-provisioned accounts; the built-in "User" role when left empty'),
      },
    },
    // ── 字段映射（oauth2 / oauth1） ──
    {
      name: 'subjectField',
      label: L('身份标识字段', 'Subject field'),
      type: 'text',
      admin: {
        description: L('用户信息里唯一标识这个外部身份的字段名，默认 sub；取不到就不让登录', 'The user-info field that uniquely identifies this external identity, "sub" by default; sign-in is refused when missing'),
        condition: (data) => (data as { kind?: string }).kind === 'oauth2' || (data as { kind?: string }).kind === 'oauth1',
      },
    },
    {
      name: 'emailField',
      label: L('邮箱字段', 'Email field'),
      type: 'text',
      admin: { description: L('默认 email', '"email" by default'), condition: (data) => (data as { kind?: string }).kind === 'oauth2' || (data as { kind?: string }).kind === 'oauth1' },
    },
    {
      name: 'emailVerifiedField',
      label: L('邮箱已验证字段', 'Email verified field'),
      type: 'text',
      admin: { description: L('取值为 true 才算已验证，默认 email_verified', 'True counts as verified, "email_verified" by default'), condition: (data) => (data as { kind?: string }).kind === 'oauth2' || (data as { kind?: string }).kind === 'oauth1' },
    },
    {
      name: 'nameField',
      label: L('姓名字段', 'Name field'),
      type: 'text',
      admin: { description: L('默认 name', '"name" by default'), condition: (data) => (data as { kind?: string }).kind === 'oauth2' || (data as { kind?: string }).kind === 'oauth1' },
    },
    {
      name: 'usernameField',
      label: L('用户名字段', 'Username field'),
      type: 'text',
      admin: { description: L('默认 username', '"username" by default'), condition: (data) => (data as { kind?: string }).kind === 'oauth2' || (data as { kind?: string }).kind === 'oauth1' },
    },
    {
      name: 'lastLoginAt',
      label: L('最近登录时间', 'Last login'),
      type: 'date',
      index: true,
      admin: {
        readOnly: true,
        description: L('最近一次经这家提供方完成的企业登录', 'The most recent enterprise sign-in completed through this provider'),
      },
    },
  ],
}
