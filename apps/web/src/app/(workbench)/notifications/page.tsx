import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import {
  isNotificationCategory,
  listNotifications,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_MAX_PAGE_SIZE,
  NOTIFICATION_PAGE_SIZE,
  type NotificationCategory,
} from '@/modules/notify'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { messagingChannelStatus } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { readSystemSettings } from '@/lib/settings'
import { parsePagination, type PaginationQuery } from '@/lib/utils/pagination'

import { ChannelStatusBar, MarkAllReadButton, NotificationList } from './NotificationList'

export const dynamic = 'force-dynamic'

const notifHref = (options: { unread?: boolean; category?: NotificationCategory | '' }) => {
  const qs = new URLSearchParams()
  if (options.unread) qs.set('unread', '1')
  if (options.category) qs.set('category', options.category)
  const str = qs.toString()
  return str ? `/notifications?${str}` : '/notifications'
}

// 通知中心（平台蓝图 4.9 / 9.6 / N5-04）：当前登录人的全部站内通知，支持未读与按分类（任务 / 复核 / 审批 / 提醒）筛选，
// 顶部展示邮件 / 短信 / 即时通讯渠道状态，管理人员可一键触发 IM 连通性测试
export default async function NotificationsPage({ searchParams }: { searchParams: Promise<PaginationQuery> }) {
  const params = await searchParams
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const payload = await getPayloadClient()
  const unreadOnly = params.unread === '1'
  const rawCategory = typeof params.category === 'string' ? params.category : ''
  const category = isNotificationCategory(rawCategory) ? rawCategory : undefined
  const { page, limit } = parsePagination(params, NOTIFICATION_PAGE_SIZE, NOTIFICATION_MAX_PAGE_SIZE)
  const result = await listNotifications(payload, { id: String(user.id) }, { page, limit, unreadOnly, category }, locale)
  const channels = messagingChannelStatus()
  const canTestIm = can(user, 'admin.access')
  // 即时通讯推送是否被系统设置关闭（关闭时渠道状态栏给出说明）
  const imEnabled = (await readSystemSettings(payload)).enableImNotifications

  return (
    <>
      <PageTitle
        action={result.unread > 0 ? <MarkAllReadButton /> : undefined}
        description={t('page.notifications.desc')}
        title={t('page.notifications.title')}
      />

      <ChannelStatusBar canTestIm={canTestIm} channels={channels} imEnabled={imEnabled} />

      {/* 状态页签（全部 / 未读）+ 分类筛选（全部 / 任务完成 / 复核协作 / 四眼审批 / 超期提醒） */}
      <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', marginBottom: 12 }}>
        <div className="notif-filter" data-testid="notif-status-filter" style={{ marginBottom: 0 }}>
          <Link className={`notif-filter-link${unreadOnly ? '' : ' active'}`} data-testid="notif-status-all" href={notifHref({ category: category || '' })}>
            {t('notif.filter.all')}
            <span className="muted"> {result.all}</span>
          </Link>
          <Link
            className={`notif-filter-link${unreadOnly ? ' active' : ''}`}
            data-testid="notif-status-unread"
            href={notifHref({ unread: true, category: category || '' })}
          >
            {t('notif.filter.unread')}
            <span className="muted"> {result.unread}</span>
          </Link>
        </div>

        <div className="notif-filter" data-testid="notif-category-filter" style={{ marginBottom: 0 }}>
          <Link
            className={`notif-filter-link${!category ? ' active' : ''}`}
            data-testid="notif-cat-all"
            href={notifHref({ unread: unreadOnly })}
          >
            {t('notif.cat.all')}
          </Link>
          {NOTIFICATION_CATEGORIES.map((cat) => (
            <Link
              className={`notif-filter-link${category === cat ? ' active' : ''}`}
              data-testid={`notif-cat-${cat}`}
              href={notifHref({ unread: unreadOnly, category: cat })}
              key={cat}
            >
              {t(`notif.cat.${cat}`)}
            </Link>
          ))}
        </div>
      </div>

      <NotificationList items={result.items} />
      <ListPager basePath="/notifications" limit={result.limit} page={result.page} params={params} totalDocs={result.total} />
    </>
  )
}
