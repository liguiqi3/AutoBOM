import { AppIcon, type AppIconName } from '@/components/AppIcon'
import { Brand } from '@/components/AppShell'
import { getT } from '@/i18n/server'

const pointIcons: AppIconName[] = ['target', 'layers', 'audit']

// 登录 / 注册 / 找回密码页左侧的品牌面板：品牌、页面标题与说明、三条产品要点。
// 面板用 CSS 渐变与网格做背景，不放与产品无关的图片
export const AuthAside = async ({ note, title }: { note: string; title: string }) => {
  const { t } = await getT()
  return (
    <aside className="auth-aside">
      <div className="auth-aside-inner">
        <Brand subtitle={t('brand.tagline')} />
        <div className="auth-copy">
          <span className="eyebrow">{t('auth.eyebrow')}</span>
          <h1>{title}</h1>
          <p>{note}</p>
        </div>
        <ul className="auth-points">
          {pointIcons.map((icon, index) => (
            <li key={icon}>
              <span className="point-icon">
                <AppIcon name={icon} />
              </span>
              <div>
                <b>{t(`auth.p${index + 1}.t`)}</b>
                <span>{t(`auth.p${index + 1}.d`)}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  )
}
