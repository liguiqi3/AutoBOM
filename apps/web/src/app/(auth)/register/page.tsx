import Link from 'next/link'

import { AuthAside } from '@/components/auth/AuthAside'
import { getT } from '@/i18n/server'
import { registrationGate } from '@/lib/settings'
import { RegisterForm } from './RegisterForm'

export default async function RegisterPage() {
  const { t } = await getT()
  // 系统设置里关闭了自助注册时，注册页只留一句说明与登录入口（注册接口同样关闭）。
  // 通到哪些路在这里判好再传给表单：邮箱路径看邮件通道、手机号路径看短信通道；填了注册邀请码时表单才显示邀请码输入框
  const gate = await registrationGate()
  return (
    <div className="auth-shell">
      <AuthAside note={t('register.asideNote')} title={t('register.title')} />
      <main className="auth-main">
        <section className="panel">
          <h2>{t('register.formTitle')}</h2>
          {gate.open || gate.smsOpen ? (
            <RegisterForm emailOpen={gate.open} inviteCodeRequired={gate.inviteRequired} smsOpen={gate.smsOpen} />
          ) : (
            <p className="muted" data-testid="register-closed">
              {gate.enabled ? t('register.channelsMissing') : t('register.closed')}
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
