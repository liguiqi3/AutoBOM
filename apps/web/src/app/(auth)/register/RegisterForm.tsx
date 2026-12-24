'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

type Stage = 'register' | 'verify'
type Path = 'email' | 'sms'

// P0-03：注册 + 验证闭环（PRD §7.2）——注册成功后进入验证面板，输入 6 位验证码激活账号；
// 未配置 SMTP 的开发环境显示 devCode 提示。
// 资料（2026-12）这一轮加了：显示名；条款勾选链到 /terms；注册邀请码（系统设置里填了才显示输入框）；
// 蜜罐字段（真人看不见，机器人填了接口会悄悄丢弃）；手机号 + 短信验证码注册（系统设置开着且短信通道可用时显示，
// 验证码在注册提交时一并验掉，成功即激活，不用再输验证码）
export const RegisterForm = ({
  emailOpen,
  inviteCodeRequired,
  smsOpen,
}: {
  emailOpen: boolean
  inviteCodeRequired: boolean
  smsOpen: boolean
}) => {
  const router = useRouter()
  const t = useT()
  const [path, setPath] = useState<Path>(emailOpen ? 'email' : 'sms')
  const [stage, setStage] = useState<Stage>('register')
  const [registeredEmail, setRegisteredEmail] = useState('')
  const [devCode, setDevCode] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [sendingCode, setSendingCode] = useState(false)

  const register = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLoading(true)
    setMessage('')
    setError('')
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email') || '')
    const phone = String(form.get('phone') || '')
    const response = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: path === 'email' ? email : '',
        phone,
        password: form.get('password'),
        confirmPassword: form.get('confirmPassword'),
        displayName: form.get('displayName'),
        agreeTerms: form.get('agreeTerms') === 'on',
        inviteCode: form.get('inviteCode'),
        smsCode: path === 'sms' ? String(form.get('smsCode') || '') : '',
        // 蜜罐字段原样带上：接口看到它有值就悄悄丢弃这次提交
        website: form.get('website'),
      }),
    })
    const result = (await response.json().catch(() => ({}))) as {
      success?: boolean
      message?: string
      devCode?: string
    }
    setLoading(false)
    if (!response.ok || !result.success) {
      setError(result.message || t('register.failed'))
      return
    }
    if (path === 'sms') {
      // 手机号注册：验证码在提交时验过，账号已激活——直接去登录
      setMessage(t('register.smsVerified'))
      setTimeout(() => router.push('/login'), 1200)
      return
    }
    setRegisteredEmail(email)
    setDevCode(result.devCode || '')
    setStage('verify')
    setMessage(result.devCode ? t('register.successDev') : t('register.successEmailed').replace('{email}', email))
  }

  const verify = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setLoading(true)
    setError('')
    const response = await fetch('/api/auth/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: registeredEmail, code: String(form.get('code') || '') }),
    })
    const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
    setLoading(false)
    if (!response.ok || !result.success) {
      setError(result.message || t('register.verifyFailed'))
      return
    }
    setMessage(t('register.verified'))
    setTimeout(() => router.push('/login'), 1200)
  }

  const resend = async () => {
    setLoading(true)
    setError('')
    const response = await fetch('/api/auth/send-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'email', target: registeredEmail, purpose: 'register' }),
    })
    const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; devCode?: string }
    setLoading(false)
    if (!response.ok || !result.success) {
      setError(result.message || t('register.resendFailed'))
      return
    }
    setDevCode(result.devCode || '')
    setMessage(result.devCode ? t('register.resentDev').replace('{code}', result.devCode) : t('register.resent'))
  }

  // 手机号路径：先取短信验证码（与登录、找回密码同一条发码接口与限流），再连同验证码一起提交注册
  const sendSmsCode = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    const phone = String(new FormData(event.currentTarget.form!).get('phone') || '')
    setSendingCode(true)
    setError('')
    setMessage('')
    try {
      const response = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'sms', target: phone, purpose: 'register' }),
      })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; devCode?: string }
      if (!response.ok || !result.success) {
        setError(result.message || t('register.sendCodeFailed'))
        return
      }
      setDevCode(result.devCode || '')
      setMessage(result.devCode ? t('register.resentDev').replace('{code}', result.devCode) : t('register.smsSent'))
    } catch {
      setError(t('register.sendCodeFailed'))
    } finally {
      setSendingCode(false)
    }
  }

  if (path === 'email' && stage === 'verify') {
    return (
      <form className="form-grid" method="post" onSubmit={verify}>
        <h2>{t('register.verifyTitle')}</h2>
        <p className="muted">{t('register.verifyDesc').replace('{email}', registeredEmail)}</p>
        {devCode && (
          <p className="muted" style={{ color: '#b45309' }}>
            {t('auth.devCode')}<strong>{devCode}</strong>
          </p>
        )}
        <div className="field">
          <label htmlFor="code">{t('auth.code')}</label>
          <input id="code" inputMode="numeric" maxLength={6} name="code" required />
        </div>
        <button className="primary" disabled={loading} type="submit">
          {loading ? t('register.verifying') : t('register.finishVerify')}
        </button>
        <button disabled={loading} onClick={resend} type="button">
          {t('register.resend')}
        </button>
        {message && <p className="muted">{message}</p>}
        {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
        <p className="muted">
          <Link href="/login">{t('register.backLogin')}</Link>
        </p>
      </form>
    )
  }

  return (
    <form className="form-grid" method="post" onSubmit={register}>
      {/* 邮箱 / 手机号两条路都通着时才显示切换；只有一条路时页签收起、表单直接就是那条路的字段 */}
      {emailOpen && smsOpen && (
        <div className="tabs" role="tablist" style={{ marginBottom: 4 }}>
          <button aria-selected={path === 'email'} className={`tab${path === 'email' ? ' active' : ''}`} data-testid="register-tab-email" onClick={() => setPath('email')} role="tab" type="button">
            {t('register.pathEmail')}
          </button>
          <button aria-selected={path === 'sms'} className={`tab${path === 'sms' ? ' active' : ''}`} data-testid="register-tab-sms" onClick={() => setPath('sms')} role="tab" type="button">
            {t('register.pathSms')}
          </button>
        </div>
      )}
      {path === 'email' && (
        <div className="field">
          <label htmlFor="email">{t('auth.email')}</label>
          <input id="email" name="email" required type="email" />
        </div>
      )}
      {/* 手机号只在短信页签上填：邮箱路径没有手机号（接口上也不收，见 api/auth/register），
          要用手机号注册就切到短信页签、验证码在提交时一并验掉 */}
      {path === 'sms' && (
        <div className="field">
          <label htmlFor="phone">{t('auth.phone')}</label>
          <input id="phone" name="phone" required />
        </div>
      )}
      <div className="field">
        <label htmlFor="displayName">{t('profile.displayName')}</label>
        <input id="displayName" maxLength={40} name="displayName" />
      </div>
      <div className="field">
        <label htmlFor="password">{t('auth.password')}</label>
        <input id="password" name="password" required type="password" />
      </div>
      <div className="field">
        <label htmlFor="confirmPassword">{t('auth.confirmPassword')}</label>
        <input id="confirmPassword" name="confirmPassword" required type="password" />
      </div>
      {/* 注册邀请码：系统设置里填了才显示（页面上判好传进来的），没填不出现 */}
      {inviteCodeRequired && (
        <div className="field">
          <label htmlFor="inviteCode">{t('auth.inviteCode')}</label>
          <input id="inviteCode" name="inviteCode" required />
        </div>
      )}
      {path === 'sms' && (
        <div className="field">
          <label htmlFor="smsCode">{t('auth.code')}</label>
          <div className="inline-action" style={{ gap: 8 }}>
            <input id="smsCode" inputMode="numeric" maxLength={6} minLength={6} name="smsCode" required />
            {/* 取码按钮在 form 里：preventDefault 别让表单提交 */}
            <button disabled={sendingCode || loading} data-testid="register-send-sms" onClick={sendSmsCode} type="button">
              {sendingCode ? t('register.sending') : t('register.sendSmsCode')}
            </button>
          </div>
        </div>
      )}
      {/* 蜜罐字段：样式收起、不进键盘焦点；真人看不到也填不了它。字段名用 website——诱使机器人往里填字符串 */}
      <div aria-hidden="true" className="honeypot-field">
        <input autoComplete="off" id="website" name="website" tabIndex={-1} type="text" />
      </div>
      <label>
        <input name="agreeTerms" required type="checkbox" /> {t('register.agree')}
      </label>
      <p className="muted" style={{ margin: 0 }}>
        <Link href="/terms" target="_blank">
          {t('register.termsRead')}
        </Link>
      </p>
      <button className="primary" data-testid="register-submit" disabled={loading} type="submit">
        {loading ? t('register.registering') : t('register.create')}
      </button>
      {message && <p className="muted">{message}</p>}
      {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
    </form>
  )
}
