import { AuthAside } from '@/components/auth/AuthAside'
import { safeNextPath } from '@/lib/auth/nextPath'
import { getT } from '@/i18n/server'
import { codeChannelUsable } from '@/lib/messaging'
import { getOidcConfig } from '@/lib/security/oidc'
import { selfRegistrationOpen } from '@/lib/settings'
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
  return (
    <div className="auth-shell">
      <AuthAside note={t('login.asideNote')} title={t('login.title')} />
      <main className="auth-main">
        <section className="panel">
          <h2>{t('login.accountTitle')}</h2>
          <LoginForm
            initialIdentifier={loginHint(params.email)}
            next={next ?? undefined}
            oidcEnabled={oidc.enabled}
            oidcProviderName={oidc.providerName}
            selfRegistrationEnabled={selfRegistrationEnabled}
            smsLoginEnabled={smsLoginEnabled}
          />
        </section>
      </main>
    </div>
  )
}
