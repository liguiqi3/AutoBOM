'use client'

import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import type { TimelineEvent } from '@/modules/bom/client'

// BOM 转化时间线：垂直事件流（上传→解析→匹配→确认→导出→审计）
// 数据层只给结构化事件，这里按界面语言拼装标题与明细
const eventIcons: Record<TimelineEvent['type'], string> = {
  upload: '📤',
  parse: '⚙️',
  match: '🎯',
  review: '✅',
  export: '📦',
  retry: '🔄',
  fail: '❌',
  system: '📋',
}

const toneColors: Record<string, string> = {
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  danger: 'var(--danger)',
  info: 'var(--info)',
  '': 'var(--muted)',
}

export const BomTimeline = ({ events }: { events: TimelineEvent[] }) => {
  const locale = useLocale()
  const t = useT()

  // 词典未收录的动作/模块回退显示原始编码
  const labelled = (namespace: 'audit.action' | 'audit.module' | 'review', value: string) => {
    const label = t(`${namespace}.${value}`)
    return label === `${namespace}.${value}` ? value : label
  }
  const fill = (key: string, params: Record<string, string | number | boolean>) =>
    Object.entries(params).reduce(
      (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
      t(key),
    )

  const renderEvent = (event: TimelineEvent) => {
    const { params } = event
    if (event.key.startsWith('tl.parse.')) {
      return {
        title: t(event.key),
        detail: fill('tl.parse.detail', {
          staging: params.stagingDone ? t('tl.stat.stagingDone') : t('tl.stat.stagingPending'),
          final: params.finalDone ? t('tl.stat.finalDone') : t('tl.stat.finalPending'),
        }),
      }
    }
    if (event.key.startsWith('tl.match.')) {
      const base = fill('tl.match.detail', params)
      const detail = [base, params.ms ? `${params.ms}ms` : '', params.error ? String(params.error) : ''].filter(Boolean).join(' · ')
      return { title: t(event.key), detail }
    }
    if (event.key === 'tl.upload' || event.key === 'tl.export') {
      return { title: t(event.key), detail: fill(`${event.key}.detail`, params) }
    }
    if (event.key === 'tl.review') {
      const action = labelled('review', String(params.action))
      const title = params.row ? fill('tl.review', { action, row: params.row }) : action
      return { title, detail: params.material ? fill('tl.review.detail', params) : '' }
    }
    if (event.key === 'tl.lifecycle') {
      const actionKey = `lc.action.${String(params.action)}`
      const actionLabel = t(actionKey) === actionKey ? String(params.action) : t(actionKey)
      const fromKey = `status.${String(params.fromStage)}`
      const toKey = `status.${String(params.toStage)}`
      const fromLabel = t(fromKey) === fromKey ? String(params.fromStage) : t(fromKey)
      const toLabel = t(toKey) === toKey ? String(params.toStage) : t(toKey)
      const stageDiff = params.fromStage !== params.toStage ? `${fromLabel} → ${toLabel}` : toLabel
      const detail = [stageDiff, params.note ? String(params.note) : ''].filter(Boolean).join(' · ')
      return { title: actionLabel, detail }
    }
    return {
      title: fill('tl.audit', { module: labelled('audit.module', String(params.module)), action: labelled('audit.action', String(params.action)) }),
      detail: params.target ? fill('tl.audit.detail', params) : '',
    }
  }

  if (events.length === 0) {
    return <div className="empty-state">{t('tl.empty')}</div>
  }

  return (
    <div className="timeline">
      {events.map((event) => {
        const { title, detail } = renderEvent(event)
        return (
          <div className="timeline-item" key={event.id}>
            <div className="timeline-marker" style={{ borderColor: toneColors[event.tone] || 'var(--line-strong)' }}>
              <span>{eventIcons[event.type] || '•'}</span>
            </div>
            <div className="timeline-content">
              <div className="timeline-header">
                <strong>{title}</strong>
                <span className="muted" style={{ fontSize: 11 }}>
                  {new Date(event.timestamp).toLocaleString(locale, {
                    hour12: false,
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              </div>
              {detail && (
                <p className="muted" style={{ fontSize: 12, margin: '2px 0' }}>{detail}</p>
              )}
              <div style={{ alignItems: 'center', display: 'flex', gap: 6, marginTop: 2 }}>
                {event.actor && event.actor !== '-' && event.actor !== '—' && (
                  <span className="muted" style={{ fontSize: 11 }}>{fill('tl.actor', { actor: event.actor })}</span>
                )}
                {event.tone && <StatusBadge value={event.tone === 'ok' ? 'completed' : event.tone === 'danger' ? 'failed' : event.tone === 'warn' ? 'running' : 'unknown'} />}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
