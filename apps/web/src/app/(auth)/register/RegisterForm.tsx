'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

type Stage = 'register' | 'verify'

// P0-03：注册 + 邮箱验证闭环（PRD §7.2）——注册成功后进入验证面板，
// 输入 6 位验证码激活账号；未配置 SMTP 的开发环境显示 devCode 提示
export const RegisterForm = () => {
  const router = useRouter()
  const t = useT()
  const [stage, setStage] = useState<Stage>('register')
  const [registeredEmail, setRegisteredEmail] = useState('')
  const [devCode, setDevCode] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const register = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLoading(true)
    setMessage('')
    setError('')
    const form = new FormData(event.currentTarget)
    const response = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: form.get('email'),
        phone: form.get('phone'),
        password: form.get('password'),
        confirmPassword: form.get('confirmPassword'),
        agreeTerms: form.get('agreeTerms') === 'on',
        inviteCode: form.get('inviteCode'),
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
    const email = String(form.get('email') || '')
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

  if (stage === 'verify') {
    return (
      <form className="form-grid" onSubmit={verify}>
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
    <form className="form-grid" onSubmit={register}>
      <div className="field">
        <label htmlFor="email">{t('auth.email')}</label>
        <input id="email" name="email" required type="email" />
      </div>
      <div className="field">
        <label htmlFor="phone">{t('auth.phone')}</label>
        <input id="phone" name="phone" />
      </div>
      <div className="field">
        <label htmlFor="password">{t('auth.password')}</label>
        <input id="password" name="password" required type="password" />
      </div>
      <div className="field">
        <label htmlFor="confirmPassword">{t('auth.confirmPassword')}</label>
        <input id="confirmPassword" name="confirmPassword" required type="password" />
      </div>
      <div className="field">
        <label htmlFor="inviteCode">{t('auth.inviteCode')}</label>
        <input id="inviteCode" name="inviteCode" />
      </div>
      <label>
        <input name="agreeTerms" required type="checkbox" /> {t('register.agree')}
      </label>
      <button className="primary" disabled={loading} type="submit">
        {loading ? t('register.registering') : t('register.create')}
      </button>
      {message && <p className="muted">{message}</p>}
      {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
    </form>
  )
}
