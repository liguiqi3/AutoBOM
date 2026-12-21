import { AuthAside } from '@/components/auth/AuthAside'
import { safeNextPath } from '@/lib/auth/nextPath'
import { getT } from '@/i18n/server'
import { codeChannelUsable } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { getOidcConfig, oidcAllowLoopbackHttp, oidcReadiness } from '@/lib/security/oidc'
import { selfRegistrationOpen } from '@/lib/settings'
import { listPublicSsoProviders } from '@/modules/identity'
import { LoginForm } from './LoginForm'

// ?next= 是登录后要回去的站内地址：没登录就访问后台页面时由 src/proxy.ts 带过来。只收站内路径，别的值一律回工作台首页
// ?email= 只用来预填账号这一栏（在线演示页带过来）：形状不像邮箱的一律不填
const loginHint = (value: string | string[] | undefined) =>
  typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value) ? value : ''

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { t } = await getT()
  const params = await searchParams
  const next = safeNextPath(typeof params.next === 'string' ? params.next : null)
  // 自助注册关闭、或者邮件服务没配置（注册了也验证不了）时，登录页不再给注册入口；
  // 短信通道不能用时（没配短信服务），不给验证码登录的页签
  const selfRegistrationEnabled = await selfRegistrationOpen()
  const smsLoginEnabled = codeChannelUsable('sms')
  const oidc = getOidcConfig()
  // 内置的那一家按 ready 决定显隐：配置了但没就绪（拿不到 JWKS、端点不合 https 策略）的不显示，
  // 免得点进去被打回。探测发现文档最多等 5 秒（缓存 1 小时），探测失败只影响显示
  const oidcReadinessResult = oidc.enabled ? await oidcReadiness(oidc, { probe: true, allowLoopbackHttp: oidcAllowLoopbackHttp() }) : { ready: false }
  // 后台配置的其余企业登录提供方：只把可序列化的清单传给客户端组件（slug 与两种语言的名称）
  let ssoProviders: Awaited<ReturnType<typeof listPublicSsoProviders>> = []
  try {
    const payload = await getPayloadClient()
    ssoProviders = (await listPublicSsoProviders(payload)).filter((provider) => provider.slug !== 'oidc')
  } catch {
    // 数据库还没就绪时登录页照常可看：少显示几家企业登录按钮，不拦密码登录
    ssoProviders = []
  }
  return (
    <div className="auth-shell">
      <AuthAside note={t('login.asideNote')} title={t('login.title')} />
      <main className="auth-main">
        <section className="panel">
          <h2>{t('login.accountTitle')}</h2>
          <LoginForm
            initialIdentifier={loginHint(params.email)}
            next={next ?? undefined}
            oidcEnabled={oidc.enabled && oidcReadinessResult.ready}
            oidcProviderName={oidc.providerName}
            selfRegistrationEnabled={selfRegistrationEnabled}
            smsLoginEnabled={smsLoginEnabled}
            ssoProviders={ssoProviders}
          />
        </section>
      </main>
    </div>
  )
}
