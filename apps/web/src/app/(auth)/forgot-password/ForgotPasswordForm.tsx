'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

type Stage = 'identifier' | 'sms-reset'

// P0-05：邮箱令牌路径 + 手机验证码重置路径（短信降级时显示 devCode 供本机闭环）
export const ForgotPasswordForm = () => {
  const router = useRouter()
  const t = useT()
  const [stage, setStage] = useState<Stage>('identifier')
  const [phone, setPhone] = useState('')
  const [devCode, setDevCode] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const submitIdentifier = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLoading(true)
    setMessage('')
    setError('')
    const form = new FormData(event.currentTarget)
    const identifier = String(form.get('identifier') || '')
    const response = await fetch('/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier }),
    })
    const result = (await response.json().catch(() => ({}))) as {
      success?: boolean
      message?: string
      channel?: string
      devCode?: string
    }
    setLoading(false)
    if (!response.ok || !result.success) {
      setError(result.message || t('forgot.submitFailed'))
      return
    }
    if (result.channel === 'sms') {
      setPhone(identifier)
      setDevCode(result.devCode || '')
      setStage('sms-reset')
      setMessage(result.devCode ? t('forgot.smsDev').replace('{code}', result.devCode) : t('forgot.smsSent'))
    } else {
      setMessage(t('forgot.emailSent'))
    }
  }

  const resetWithSms = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setLoading(true)
    setError('')
    const response = await fetch('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone,
        code: String(form.get('code') || ''),
        password: String(form.get('password') || ''),
      }),
    })
    const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
    setLoading(false)
    if (!response.ok || !result.success) {
      setError(result.message || t('forgot.resetFailed'))
      return
    }
    setMessage(t('forgot.resetDone'))
    setTimeout(() => router.push('/login'), 1200)
  }

  if (stage === 'sms-reset') {
    return (
      <form className="form-grid" method="post" onSubmit={resetWithSms}>
        <h2>{t('forgot.resetTitle')}</h2>
        <p className="muted">{t('forgot.resetDesc').replace('{phone}', phone)}</p>
        {devCode && (
          <p className="muted" style={{ color: '#b45309' }}>
            {t('auth.devCode')}<strong>{devCode}</strong>
          </p>
        )}
        <div className="field">
          <label htmlFor="code">{t('auth.code')}</label>
          <input id="code" inputMode="numeric" maxLength={6} name="code" required />
        </div>
        <div className="field">
          <label htmlFor="password">{t('auth.newPassword')}</label>
          <input id="password" minLength={8} name="password" required type="password" />
        </div>
        <button className="primary" disabled={loading} type="submit">
          {loading ? t('forgot.resetting') : t('forgot.finish')}
        </button>
        {message && <p className="muted">{message}</p>}
        {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
      </form>
    )
  }

  return (
    <form className="form-grid" method="post" onSubmit={submitIdentifier}>
      <div className="field">
        <label htmlFor="identifier">{t('login.identifier')}</label>
        <input id="identifier" name="identifier" required />
      </div>
      <button className="primary" disabled={loading} type="submit">
        {loading ? t('common.submitting') : t('forgot.send')}
      </button>
      {message && <p className="muted">{message}</p>}
      {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
      <p className="muted">
        <Link href="/login">{t('register.backLogin')}</Link>
      </p>
    </form>
  )
}
