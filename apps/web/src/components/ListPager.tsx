'use client'

import Link from 'next/link'

import { useLocale, useT } from '@/i18n/I18nProvider'
import { countText } from '@/i18n/dictionaries'
import { buildPageHref, pageWindow, type PaginationQuery } from '@/lib/utils/pagination'

// 列表页通用翻页条：保留当前筛选条件，文案随界面语言
export const ListPager = ({
  params,
  page,
  totalDocs,
  limit,
  basePath,
}: {
  params: PaginationQuery
  page: number
  totalDocs: number
  limit: number
  basePath: string
}) => {
  const t = useT()
  const locale = useLocale()
  const totalPages = Math.max(1, Math.ceil(totalDocs / limit))
  if (totalPages <= 1) {
    return (
      <p className="muted" style={{ marginTop: 10 }}>
        {totalDocs} {countText(locale, 'common.records', totalDocs)}
      </p>
    )
  }
  const prev = Math.max(1, page - 1)
  const next = Math.min(totalPages, page + 1)
  return (
    <nav aria-label={t('common.page')} className="pager">
      <Link aria-label={t('common.page')} href={`${basePath}${buildPageHref(params, prev)}`}>
        ‹
      </Link>
      {pageWindow(page, totalPages).map((item, index, window) => (
        <span key={item} style={{ alignItems: 'center', display: 'flex', gap: 4 }}>
          {index > 0 && window[index - 1] < item - 1 && <span className="muted">…</span>}
          <Link
            aria-current={item === page ? 'page' : undefined}
            aria-label={`${t('common.page')} ${item}`} href={`${basePath}${buildPageHref(params, item)}`}
          >
            {item}
          </Link>
        </span>
      ))}
      <Link aria-label={t('common.page')} href={`${basePath}${buildPageHref(params, next)}`}>
        ›
      </Link>
      <span className="muted">
        {page}/{totalPages} · {totalDocs} {countText(locale, 'common.records', totalDocs)}
      </span>
    </nav>
  )
}
