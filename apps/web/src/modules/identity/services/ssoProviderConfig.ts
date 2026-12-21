import { isAllowedOidcUrl } from '@/lib/security/oidcProtocol'

// 企业登录提供方（sso-providers 集合）的归一化与校验：纯函数，不碰数据库。
// 集合的钩子用它在保存前拦截配置错误（后台表单里看得到原因，词典键经 translatorOf 按后台语言取词），
// 单元用例逐条核对；路由发起登录前也会再走一遍（配置可能在保存之后被改坏，运行时一律 fail closed）。
//
// 三类提供方（kind）：
//   oidc   走发现文档（issuerUrl），可选显式端点；协议层复用 lib/security/oidc.ts 的 OIDC 全套
//   oauth2 授权码 + PKCE（S256），授权 / 令牌 / 用户信息三个地址显式配置，字段映射把用户信息整理成本平台的身份
//   oauth1 RFC 5849 的 1.0a：临时令牌 → 授权 → oauth_verifier 换访问令牌 → 取用户信息；
//          签名只认 HMAC-SHA1 与 RSA-SHA1（PLAINTEXT 把秘密放在明文里传输，一律不认）

export const SSO_PROVIDER_KINDS = ['oidc', 'oauth2', 'oauth1'] as const
export type SsoProviderKind = (typeof SSO_PROVIDER_KINDS)[number]

export const SSO_SIGNATURE_METHODS = ['HMAC-SHA1', 'RSA-SHA1'] as const
export type SsoSignatureMethod = (typeof SSO_SIGNATURE_METHODS)[number]

export const SSO_TOKEN_AUTH_METHODS = ['basic', 'post'] as const
export type SsoTokenAuthMethod = (typeof SSO_TOKEN_AUTH_METHODS)[number]

// slug 留给环境变量配置的内置那一家（/api/auth/oidc/* 与 users.oidcSubject 的存量绑定）
export const RESERVED_SSO_SLUGS: readonly string[] = ['oidc']

// slug 规则：小写字母或数字开头，只含小写字母、数字与连字符，最长 64。
// 它出现在回调地址与登录按钮的测试锚点上，也是账号关联表的外部键——创建之后不许改
export const SSO_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

// 校验问题的形状：词典键 + 参数（参数只放英文的技术名，六种语言各取各的句子）。
// 集合钩子按后台语言取词后抛出；apiMessages 的「按词典键取词」登记保证经应用路由调用时也能按请求语言回
export interface SsoProviderProblem {
  key: string
  params?: Record<string, string>
}

export const ssoSlugProblem = (slug: unknown): SsoProviderProblem | null => {
  if (typeof slug !== 'string' || slug.trim() === '') return { key: 'adm.sso.reason.slugInvalid' }
  if (!SSO_SLUG_PATTERN.test(slug)) return { key: 'adm.sso.reason.slugInvalid' }
  if (RESERVED_SSO_SLUGS.includes(slug)) return { key: 'adm.sso.reason.slugReserved' }
  return null
}

// 字段映射的默认值：通用 OAuth 2 / OAuth 1.0a 的用户信息没有统一的字段名，逐家在后台映射。
// subject 是本平台识别这个外部身份的唯一键，取不到就不让登录（协议层拒），所以它是唯一必填的映射
export const SSO_MAPPING_DEFAULTS = {
  subjectField: 'sub',
  emailField: 'email',
  emailVerifiedField: 'email_verified',
  nameField: 'name',
  usernameField: 'username',
} as const

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

// 归一化后的配置形状：服务层与协议层只认它，不认集合文档本身
export interface NormalizedSsoProvider {
  slug: string
  kind: SsoProviderKind
  clientId: string
  authorizationEndpoint: string
  tokenEndpoint: string
  userinfoEndpoint: string
  scopes: string
  /** 仅 kind=oidc：发现文档的签发方地址与显式 JWKS 地址（oauth2 / oauth1 为空串） */
  issuerUrl: string
  jwksUri: string
  /** 仅 kind=oauth1：临时令牌与访问令牌端点（其余类型为空串） */
  requestTokenEndpoint: string
  accessTokenEndpoint: string
  usePkce: boolean
  tokenAuthMethod: SsoTokenAuthMethod
  signatureMethod: SsoSignatureMethod
  linkByEmail: boolean
  trustEmail: boolean
  autoProvision: boolean
  mapping: { subject: string; email: string; emailVerified: string; name: string; username: string }
}

// 端点地址的 https 策略与运行时同一套（lib/security/oidcProtocol）：https 一律可以；
// 本机回环上的 http 只在显式放行（非生产与用例）时可以。field 是英文的技术名（授权地址 authorization endpoint 等），
// 各语言的句子里原样带上它；不认识的值先过 URL 解析这一关，解析不开也按不合策略拒（fail closed）
export const ssoEndpointProblem = (rawUrl: unknown, allowLoopbackHttp: boolean, field: string): SsoProviderProblem | null => {
  const url = textOf(rawUrl)
  if (!url) return null
  if (!isAllowedOidcUrl(url, allowLoopbackHttp)) return { key: 'adm.sso.reason.endpointInsecure', params: { field } }
  return null
}

// 各端点字段在问题句子里带的英文技术名（不放中文：六种语言的句子各自组织语序）
const ENDPOINT_FIELDS: Record<string, string> = {
  issuerUrl: 'issuer URL',
  authorizationEndpoint: 'authorization endpoint',
  tokenEndpoint: 'token endpoint',
  userinfoEndpoint: 'user info endpoint',
  requestTokenEndpoint: 'request token endpoint',
  accessTokenEndpoint: 'access token endpoint',
  jwksUri: 'JWKS URL',
}

// 保存前的完整校验。hasClientSecret / hasRsaPrivateKey：密钥密文是否已在库里（更新时没提交新密钥就沿用旧的）。
// allowLoopbackHttp 与运行时同一个开关（非生产放行本机回环的 http）。
// 返回的问题清单逐条带词典键；空数组表示配置可用
export const collectSsoProviderProblems = (
  doc: Record<string, unknown>,
  options: { allowLoopbackHttp: boolean; hasClientSecret?: boolean; hasRsaPrivateKey?: boolean },
): SsoProviderProblem[] => {
  const problems: SsoProviderProblem[] = []
  const slugProblem = ssoSlugProblem(doc.slug)
  if (slugProblem) problems.push(slugProblem)

  const kind = doc.kind as SsoProviderKind | undefined
  if (!kind || !SSO_PROVIDER_KINDS.includes(kind)) {
    problems.push({ key: 'adm.sso.reason.kindInvalid' })
    return problems
  }

  // 各类都要有的：客户端标识。给了值的端点逐个过 https 策略
  if (!textOf(doc.clientId)) problems.push({ key: 'adm.sso.reason.clientIdRequired' })
  for (const field of Object.keys(ENDPOINT_FIELDS)) {
    if (doc[field] === undefined || doc[field] === null || textOf(doc[field]) === '') continue
    const problem = ssoEndpointProblem(doc[field], options.allowLoopbackHttp, ENDPOINT_FIELDS[field]!)
    if (problem) problems.push(problem)
  }

  // 该类必填的端点缺了 → 拒（oidc 的端点都可缺：走发现文档）
  const requireEndpoints = (fields: string[]) => {
    for (const field of fields) {
      if (!textOf(doc[field])) problems.push({ key: 'adm.sso.reason.endpointRequired', params: { field: ENDPOINT_FIELDS[field]! } })
    }
  }

  if (kind === 'oauth2') {
    requireEndpoints(['authorizationEndpoint', 'tokenEndpoint', 'userinfoEndpoint'])
    // 令牌端点认证 basic / post 都要用客户端秘密：新建时没提交、库里也没有 → 拒
    if (!options.hasClientSecret) problems.push({ key: 'adm.sso.reason.secretRequired' })
  } else if (kind === 'oauth1') {
    requireEndpoints(['requestTokenEndpoint', 'authorizationEndpoint', 'accessTokenEndpoint', 'userinfoEndpoint'])
    const signatureMethod = textOf(doc.signatureMethod) as SsoSignatureMethod
    if (!SSO_SIGNATURE_METHODS.includes(signatureMethod)) {
      // PLAINTEXT 与写错的值都不认：HMAC-SHA1 / RSA-SHA1 二选一
      problems.push({ key: 'adm.sso.reason.signatureInvalid' })
    } else if (signatureMethod === 'HMAC-SHA1' && !options.hasClientSecret) {
      problems.push({ key: 'adm.sso.reason.hmacSecretRequired' })
    } else if (signatureMethod === 'RSA-SHA1' && !options.hasRsaPrivateKey) {
      problems.push({ key: 'adm.sso.reason.rsaKeyRequired' })
    }
  } else if (kind === 'oidc') {
    // issuerUrl 必填；显式端点都可选（缺了走发现文档）。令牌端点认证要秘密
    if (!textOf(doc.issuerUrl)) problems.push({ key: 'adm.sso.reason.issuerRequired' })
    if (!options.hasClientSecret) problems.push({ key: 'adm.sso.reason.secretRequired' })
  }

  // oauth2 / oauth1 的字段映射：subject 是识别外部身份的唯一键，不许为空；其余留空用默认值
  if ((kind === 'oauth2' || kind === 'oauth1') && !textOf(doc.subjectField)) {
    problems.push({ key: 'adm.sso.reason.subjectFieldRequired' })
  }
  return problems
}

// 归一化：去掉首尾空白、映射留空补默认、开关布尔化。集合读取钩子与服务层都用它，
// 保证协议层拿到的字符串形状一致（比如 scopes 里的多余空格）
export const normalizeSsoProvider = (doc: Record<string, unknown>): NormalizedSsoProvider => {
  const kind = (SSO_PROVIDER_KINDS.includes(doc.kind as SsoProviderKind) ? doc.kind : 'oauth2') as SsoProviderKind
  const mappingValue = (value: unknown, fallback: string): string => {
    const text = textOf(value)
    return text === '' ? fallback : text
  }
  const scopesDefault = kind === 'oidc' ? 'openid email profile' : 'profile email'
  return {
    slug: textOf(doc.slug),
    kind,
    clientId: textOf(doc.clientId),
    authorizationEndpoint: textOf(doc.authorizationEndpoint),
    tokenEndpoint: textOf(doc.tokenEndpoint),
    userinfoEndpoint: textOf(doc.userinfoEndpoint),
    scopes: textOf(doc.scopes) || scopesDefault,
    issuerUrl: kind === 'oidc' ? textOf(doc.issuerUrl) : '',
    jwksUri: kind === 'oidc' ? textOf(doc.jwksUri) : '',
    requestTokenEndpoint: kind === 'oauth1' ? textOf(doc.requestTokenEndpoint) : '',
    accessTokenEndpoint: kind === 'oauth1' ? textOf(doc.accessTokenEndpoint) : '',
    usePkce: kind === 'oauth2' ? doc.usePkce !== false : false,
    tokenAuthMethod: (doc.tokenAuthMethod === 'post' ? 'post' : 'basic') as SsoTokenAuthMethod,
    signatureMethod: (SSO_SIGNATURE_METHODS.includes(doc.signatureMethod as SsoSignatureMethod) ? doc.signatureMethod : 'HMAC-SHA1') as SsoSignatureMethod,
    linkByEmail: doc.linkByEmail === true,
    trustEmail: doc.trustEmail === true,
    autoProvision: doc.autoProvision === true,
    mapping: {
      subject: mappingValue(doc.subjectField, SSO_MAPPING_DEFAULTS.subjectField),
      email: mappingValue(doc.emailField, SSO_MAPPING_DEFAULTS.emailField),
      emailVerified: mappingValue(doc.emailVerifiedField, SSO_MAPPING_DEFAULTS.emailVerifiedField),
      name: mappingValue(doc.nameField, SSO_MAPPING_DEFAULTS.nameField),
      username: mappingValue(doc.usernameField, SSO_MAPPING_DEFAULTS.usernameField),
    },
  }
}
