import Link from 'next/link'

import { getT } from '@/i18n/server'

// 404 面板：详情页的记录不存在，或不在当前账号的客户范围内。
// 越权访问与不存在一律按 404 处理，避免被用来探测记录是否存在；scope 决定返回入口
export const NotFoundPanel = async ({ scope }: { scope: 'site' | 'workbench' }) => {
  const { t } = await getT()
  return (
    <section className="card">
      <h2>{t('notFound.title')}</h2>
      <p className="muted">{t(scope === 'site' ? 'notFound.site' : 'notFound.workbench')}</p>
      <p>
        {scope === 'site' ? (
          <Link className="button" href="/">
            {t('notFound.home')}
          </Link>
        ) : (
          <Link className="button" href="/dashboard">
            {t('common.backWorkbench')}
          </Link>
        )}
      </p>
    </section>
  )
}
