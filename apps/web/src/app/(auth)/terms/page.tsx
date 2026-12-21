import Link from 'next/link'

import { AuthAside } from '@/components/auth/AuthAside'
import { getT } from '@/i18n/server'

// 服务条款页（资料这一轮）：注册表单的「同意条款」勾选框链到这里。服务端渲染的一页静态文字，
// 文案走词典（terms.*，六种语言都有）。这是 AutoBOM 自带实例的示例条款：企业自建实例必须替换成自己的条款
// （有意不链接到任何内部文档——页面是给访客看的）；版本号与注册时记录在账号上的 termsVersion 一致（lib/settings 的 REGISTER_TERMS_VERSION）
export default async function TermsPage() {
  const { t } = await getT()
  const sections: Array<[titleKey: string, bodyKey: string]> = [
    ['terms.section.purpose.title', 'terms.section.purpose.body'],
    ['terms.section.account.title', 'terms.section.account.body'],
    ['terms.section.use.title', 'terms.section.use.body'],
    ['terms.section.data.title', 'terms.section.data.body'],
    ['terms.section.limitation.title', 'terms.section.limitation.body'],
  ]

  return (
    <div className="auth-shell">
      <AuthAside note={t('terms.asideNote')} title={t('terms.title')} />
      <main className="auth-main">
        <section className="panel" data-testid="terms-page">
          <p className="muted">{t('terms.sampleNotice')}</p>
          {sections.map(([titleKey, bodyKey]) => (
            <div key={titleKey}>
              <h3>{t(titleKey)}</h3>
              <p className="muted">{t(bodyKey)}</p>
            </div>
          ))}
          <p>
            {t('terms.versionPrefix')}
            {t('terms.version')}
          </p>
          <p className="muted">
            <Link href="/register">{t('terms.backRegister')}</Link>
          </p>
        </section>
      </main>
    </div>
  )
}
