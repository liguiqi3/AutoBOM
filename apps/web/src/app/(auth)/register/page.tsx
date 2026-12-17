import Link from 'next/link'

import { AuthAside } from '@/components/auth/AuthAside'
import { getT } from '@/i18n/server'
import { selfRegistrationOpen } from '@/lib/settings'
import { RegisterForm } from './RegisterForm'

export default async function RegisterPage() {
  const { t } = await getT()
  // 系统设置里关闭了自助注册时，注册页只留一句说明与登录入口（注册接口同样关闭）
  const selfRegistration = await selfRegistrationOpen()
  return (
    <div className="auth-shell">
      <AuthAside note={t('register.asideNote')} title={t('register.title')} />
      <main className="auth-main">
        <section className="panel">
          <h2>{t('register.formTitle')}</h2>
          {selfRegistration ? (
            <RegisterForm />
          ) : (
            <p className="muted" data-testid="register-closed">
              {t('register.closed')}
            </p>
          )}
          <p className="muted">
            {t('register.hasAccount')} <Link href="/login">{t('register.goLogin')}</Link>
          </p>
        </section>
      </main>
    </div>
  )
}
