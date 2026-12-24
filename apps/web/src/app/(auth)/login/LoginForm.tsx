'use client'

import Link from 'next/link'
import { useState } from 'react'

import { useLocale, useT } from '@/i18n/I18nProvider'

type LoginMode = 'password' | 'code'

// 后台配置的企业登录提供方在登录页上的形状：只有 slug、两种语言的名称与类型（服务端给的可序列化数据）
export interface SsoProviderButton {
  slug: string
  name: string
  nameEn: string
  kind: 'oidc' | 'oauth2' | 'oauth1'
}

// P0-04：密码登录 + 手机验证码登录双模式（验证码链路本机走 devCode 降级）
// next：登录后要回去的站内地址（没登录就访问后台页面时带过来的），登录页已经校验过；没有就回工作台首页。
// selfRegistrationEnabled：系统设置里关闭自助注册（或邮件服务没配置、注册了也验证不了）后，不再给注册入口（登录页传入）
// smsLoginEnabled：短信通道不能用时不给验证码登录的页签（登录页传入）
// initialIdentifier：地址上带的 ?email=，只预填账号这一栏（在线演示页带过来，少敲一次）；不预填密码、不自动提交
// oidcProviderName：部署方在环境变量里配置的单点登录提供方名称；没配置时按当前语言显示通用的叫法
// ssoProviders：后台配置的其余企业登录提供方（登录页服务端取好清单传进来）；内置的那一家走上面两个属性
export const LoginForm = ({
  next,
  selfRegistrationEnabled = true,
  smsLoginEnabled = true,
  oidcEnabled = false,
  oidcProviderName,
  ssoProviders = [],
  initialIdentifier = '',
}: {
  next?: string
  selfRegistrationEnabled?: boolean
  smsLoginEnabled?: boolean
  oidcEnabled?: boolean
  oidcProviderName?: string
  ssoProviders?: SsoProviderButton[]
  initialIdentifier?: string
}) => {
  const t = useT()
  const locale = useLocale()
  const [mode, setMode] = useState<LoginMode>('password')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [codeSent, setCodeSent] = useState(false)
  const [needs2FA, setNeeds2FA] = useState(false)
  // 验证码登录第二步的凭据：有了它就只提交动态码
  const [pendingToken, setPendingToken] = useState('')

  const loginWithPassword = async (form: FormData) => {
    const rawTotp = String(form.get('totpCode') || '').trim()
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: form.get('identifier'),
        password: form.get('password'),
        rememberMe: form.get('rememberMe') === 'on',
        ...(rawTotp ? { totpCode: rawTotp } : {}),
      }),
    })
    const result = (await response.json().catch(() => ({}))) as {
      success?: boolean
      requires2FA?: boolean
      message?: string
      redirectTo?: string
    }
    if (!response.ok || !result.success) {
      if (result.requires2FA) setNeeds2FA(true)
      setError(result.message || t('login.failed'))
      return
    }
    window.location.href = next || result.redirectTo || '/dashboard'
  }

  const sendLoginCode = async (phone: string) => {
    if (!phone || phone.length < 5) {
      setError(t('login.pickPhone'))
      return
    }
    setLoading(true)
    setError('')
    const response = await fetch('/api/auth/send-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'sms', target: phone, purpose: 'login' }),
    })
    const result = (await response.json().catch(() => ({}))) as {
      success?: boolean
      message?: string
      devCode?: string
    }
    setLoading(false)
    if (!response.ok || !result.success) {
      setError(result.message || t('login.codeFailed'))
      return
    }
    setCodeSent(true)
    setMessage(result.devCode ? `${t('login.devCode').replace('{code}', result.devCode)}` : t('login.codeSent'))
  }

  const loginWithCode = async (form: FormData) => {
    const rawTotp = String(form.get('totpCode') || '').trim()
    const response = await fetch('/api/auth/login-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // 开了两步验证的账号分两步：第一步验短信验证码后服务端返回一张两步验证凭据，第二步只带它与动态码
      body: JSON.stringify(
        pendingToken
          ? { pendingToken, totpCode: rawTotp }
          : { phone: form.get('phone'), code: form.get('code'), ...(rawTotp ? { totpCode: rawTotp } : {}) },
      ),
    })
    const result = (await response.json().catch(() => ({}))) as {
      success?: boolean
      requires2FA?: boolean
      pendingToken?: string
      message?: string
      redirectTo?: string
    }
    if (!response.ok || !result.success) {
      if (result.requires2FA) {
        setNeeds2FA(true)
        if (result.pendingToken) setPendingToken(result.pendingToken)
      } else if (pendingToken) {
        // 凭据过期或被拒（输错动态码时服务端仍会带 requires2FA）：回到第一步重新输手机号与验证码
        setPendingToken('')
        setNeeds2FA(false)
      }
      setError(result.message || t('login.codeLoginFailed'))
      return
    }
    window.location.href = next || result.redirectTo || '/dashboard'
  }

  return (
    <form
      className="form-grid"
      method="post"
      onSubmit={async (event) => {
        event.preventDefault()
        setLoading(true)
        setMessage('')
        setError('')
        const form = new FormData(event.currentTarget)
        try {
          if (mode === 'password') await loginWithPassword(form)
          else await loginWithCode(form)
        } finally {
          setLoading(false)
        }
      }}
    >
      {/* 没配短信服务的部署里验证码登录走不通：登录页不传 smsLoginEnabled，这一组页签整个不出现，只留密码登录 */}
      {smsLoginEnabled && (
        <div className="tabs" role="tablist" style={{ marginBottom: 12 }}>
          <button
            aria-selected={mode === 'password'}
            className={`tab ${mode === 'password' ? 'active' : ''}`}
            onClick={() => {
              setMode('password')
              setError('')
              setNeeds2FA(false)
              setPendingToken('')
            }}
            role="tab"
            type="button"
          >
            {t('login.passwordTab')}
          </button>
          <button
            aria-selected={mode === 'code'}
            className={`tab ${mode === 'code' ? 'active' : ''}`}
            onClick={() => {
              setMode('code')
              setError('')
              setMessage('')
              setNeeds2FA(false)
              setPendingToken('')
            }}
            role="tab"
            type="button"
          >
            {t('login.smsTab')}
          </button>
        </div>
      )}

      {mode === 'password' ? (
        <>
          <div className="field">
            <label htmlFor="identifier">{t('login.identifier')}</label>
            <input defaultValue={initialIdentifier} id="identifier" name="identifier" required />
          </div>
          <div className="field">
            <label htmlFor="password">{t('login.password')}</label>
            <input id="password" name="password" required type="password" />
          </div>
          <label className="inline-check">
            <input name="rememberMe" type="checkbox" /> {t('login.remember')}
          </label>
        </>
      ) : (
        <>
          <div className="field">
            <label htmlFor="phone">{t('login.phone')}</label>
            <input id="phone" name="phone" readOnly={Boolean(pendingToken)} required />
          </div>
          {pendingToken ? null : (
            <div className="field">
              <label htmlFor="code">{t('login.code')}</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input id="code" inputMode="numeric" maxLength={6} name="code" required />
                <button
                  disabled={loading}
                  onClick={() =>
                    sendLoginCode(String((document.getElementById('phone') as HTMLInputElement | null)?.value || ''))
                  }
                  type="button"
                >
                  {codeSent ? t('login.resend') : t('login.getCode')}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* 开了两步验证的账号，两种登录方式都要过动态码 */}
      {needs2FA && (
        <div className="field">
          <label htmlFor="totpCode">{t('login.totpLabel')}</label>
          <input
            autoComplete="one-time-code"
            data-testid="login-totp-input"
            id="totpCode"
            name="totpCode"
            placeholder={t('login.totpPlaceholder')}
            required
          />
        </div>
      )}

      <button className="primary" disabled={loading} type="submit">
        {loading ? t('login.signingIn') : t('login.submit')}
      </button>
      {/* 企业登录按钮：内置的那一家（环境变量配置、ready 才传进来）在前，后台配置的按登录顺序跟在后面。
          名称按界面语言取（中文用 name，其余语言用 nameEn，都空回通用叫法）；分隔线只在有按钮时出现 */}
      {(oidcEnabled || ssoProviders.length > 0) && (
        <>
          <div className="muted" data-testid="login-sso-or" style={{ textAlign: 'center' }}>
            {t('login.ssoOr')}
          </div>
          {oidcEnabled && (
            <a
              className="button"
              data-testid="login-oidc-btn"
              href={next ? `/api/auth/oidc/login?next=${encodeURIComponent(next)}` : '/api/auth/oidc/login'}
              style={{ textAlign: 'center' }}
            >
              {oidcProviderName || t('login.ssoDefault')}
            </a>
          )}
          {ssoProviders.map((provider) => (
            <a
              className="button"
              data-testid={`login-sso-btn-${provider.slug}`}
              href={next ? `/api/auth/sso/${provider.slug}/login?next=${encodeURIComponent(next)}` : `/api/auth/sso/${provider.slug}/login`}
              key={provider.slug}
              style={{ textAlign: 'center' }}
            >
              {t('login.ssoButton').replace('{name}', locale === 'zh' ? provider.name || provider.nameEn : provider.nameEn || provider.name)}
            </a>
          ))}
        </>
      )}
      {message && <p className="muted">{message}</p>}
      {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
      <p className="muted">
        <Link href="/forgot-password">{t('login.forgot')}</Link>
        {selfRegistrationEnabled && (
          <>
            {' · '}
            <Link href="/register">{t('login.register')}</Link>
          </>
        )}
      </p>
    </form>
  )
}
