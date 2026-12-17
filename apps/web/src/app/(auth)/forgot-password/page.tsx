import Link from 'next/link'

import { AuthAside } from '@/components/auth/AuthAside'
import { getT } from '@/i18n/server'
import { ForgotPasswordForm } from './ForgotPasswordForm'

export default async function ForgotPasswordPage() {
  const { t } = await getT()
  return (
    <div className="auth-shell">
      <AuthAside note={t('forgot.asideNote')} title={t('forgot.title')} />
      <main className="auth-main">
        <section className="panel">
          <h2>{t('forgot.formTitle')}</h2>
          <ForgotPasswordForm />
          <p className="muted">
            <Link href="/login">{t('register.backLogin')}</Link>
          </p>
        </section>
      </main>
    </div>
  )
}
