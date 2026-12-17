'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { useLocale, useT } from '@/i18n/I18nProvider'

export type ExternalConnectionOption = {
  id: string
  name: string
  type: 'odoo' | 'jira' | 'confluence' | 'generic_erp'
  mode: 'mock' | 'live'
}

export type ExternalLinkBadge = {
  id: string
  provider: string
  externalType: string
  externalKey: string
  externalUrl?: string | null
  syncStatus: string
  auto?: boolean
}

// BOM 详情页外部系统一键同步与双向追溯条（v0.30.0）：
// 仅在存在启用的 Odoo / Jira / Confluence 连接或已有追溯记录时渲染，零界面噪音。
// 操作按钮只对有 bom.export 的账号显示（服务端对三个连接器也都校验它）；没有权限的账号只看得到追溯徽标。
export const BomExternalSyncBar = ({
  bomFileId,
  connections,
  links,
  canExport,
}: {
  bomFileId: string
  connections: ExternalConnectionOption[]
  links: ExternalLinkBadge[]
  canExport: boolean
}) => {
  const router = useRouter()
  const t = useT()
  const locale = useLocale()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [warn, setWarn] = useState('')
  const [error, setError] = useState('')

  if (connections.length === 0 && links.length === 0) return null

  const triggerSyncAll = async () => {
    setBusyId('__all__')
    setNotice('')
    setWarn('')
    setError('')
    try {
      const res = await fetch('/api/v1/integrations/sync-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bomFileId }),
      })
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
        data?: {
          total?: number
          succeeded?: number
          failed?: number
          results?: Array<{ connectionName?: string; provider?: string; ok?: boolean; error?: string }>
        }
      }
      if (!res.ok || !body.success) throw new Error(body.message || t('sync.err.syncAllFailed'))
      const succeeded = body.data?.succeeded ?? 0
      const total = body.data?.total ?? 0
      const failed = body.data?.failed ?? 0
      if (failed > 0) {
        // 部分失败：把失败的连接与原因逐条列出来，方便直接定位是哪个系统、什么问题
        const detail = (body.data?.results || [])
          .filter((r) => !r.ok)
          .map((r) =>
            t('sync.itemDetail')
              .replace('{name}', r.connectionName || r.provider || t('sync.connectionFallback'))
              .replace('{reason}', r.error || t('sync.unknownReason')),
          )
          .join(locale === 'zh' || locale === 'ja' ? '；' : '; ')
        setWarn(
          t('sync.allPartial')
            .replace('{succeeded}', String(succeeded))
            .replace('{total}', String(total))
            .replace('{failed}', String(failed))
            .replace('{detail}', detail),
        )
      } else {
        setNotice(t('sync.allDone').replace('{succeeded}', String(succeeded)).replace('{total}', String(total)))
      }
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sync.err.syncAllFailed'))
    } finally {
      setBusyId(null)
    }
  }

  const triggerSync = async (conn: ExternalConnectionOption) => {
    setBusyId(conn.id)
    setNotice('')
    setWarn('')
    setError('')
    try {
      const endpoint =
        conn.type === 'odoo'
          ? '/api/v1/integrations/odoo/push'
          : conn.type === 'jira'
            ? '/api/v1/integrations/jira/issues'
            : '/api/v1/integrations/confluence/publish'

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId: conn.id, bomFileId }),
      })
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
        data?: { externalBomId?: string; issueKey?: string; pageId?: string; pageVersion?: number; action?: string }
      }
      if (!res.ok || !body.success) throw new Error(body.message || t('sync.err.syncFailed'))

      const refLabel =
        body.data?.externalBomId
          ? `Odoo BOM #${body.data.externalBomId}`
          : body.data?.issueKey
            ? `Jira ${body.data.issueKey}`
            : body.data?.pageId
              ? t('sync.refConfluence')
                  .replace('{id}', String(body.data.pageId))
                  .replace('{version}', String(body.data.pageVersion || 1))
              : t('sync.refSynced')
      // 三个连接器对同一连接的同一份 BOM 都是幂等的：告诉使用者这次是新建还是原地更新
      const actionLabel = body.data?.action === 'updated' ? t('sync.actionUpdated') : body.data?.action === 'created' ? t('sync.actionCreated') : ''
      const resultText = actionLabel ? t('sync.resultWithAction') : t('sync.result')
      setNotice(resultText.replace('{name}', conn.name).replace('{ref}', refLabel).replace('{action}', actionLabel))
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sync.err.externalFailed'))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div
      className="card"
      data-testid="bom-external-sync-bar"
      style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', marginBottom: 14, padding: '10px 14px' }}
    >
      <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>{t('sync.title')}</strong>
        {/* 往外部系统写数据的按钮只对有 bom.export 的账号显示；Odoo CSV 是读取接口（bom.read 即可），不在此列 */}
        {canExport &&
          connections
            .filter((c) => c.type === 'odoo' || c.type === 'jira' || c.type === 'confluence')
            .map((conn) => (
              <button
                className="button"
                disabled={busyId !== null}
                key={conn.id}
                onClick={() => void triggerSync(conn)}
                type="button"
              >
                {busyId === conn.id
                  ? t('sync.syncing')
                  : conn.type === 'odoo'
                    ? t('sync.pushOdoo').replace('{name}', conn.name)
                    : conn.type === 'jira'
                      ? t('sync.syncJira').replace('{name}', conn.name)
                      : t('sync.publishConfluence').replace('{name}', conn.name)}
              </button>
            ))}
        <a className="button" download href={`/api/v1/boms/${bomFileId}/export?format=odoo_csv`}>
          ↓ Odoo CSV
        </a>
        {canExport && connections.filter((c) => c.type === 'odoo' || c.type === 'jira' || c.type === 'confluence').length > 1 && (
          <button className="button" data-testid="bom-sync-all-btn" disabled={busyId !== null} onClick={() => void triggerSyncAll()} type="button">
            {busyId === '__all__' ? t('sync.syncing') : t('sync.syncAll')}
          </button>
        )}
      </div>

      {links.length > 0 && (
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {links.map((link) => {
            const label = `${link.provider.toUpperCase()}: ${link.externalKey}`
            const content = (
              <>
                {label}
                {link.auto && (
                  <span
                    data-testid="external-link-auto-tag"
                    style={{
                      background: 'rgba(14, 116, 144, 0.14)',
                      borderRadius: 4,
                      color: '#0e7490',
                      fontSize: 10,
                      marginLeft: 5,
                      padding: '1px 4px',
                    }}
                  >
                    {t('sync.auto')}
                  </span>
                )}
              </>
            )
            return link.externalUrl ? (
              <a className="badge" href={link.externalUrl} key={link.id} rel="noreferrer" target="_blank">
                {content}
              </a>
            ) : (
              <span className="badge" key={link.id}>
                {content}
              </span>
            )
          })}
        </div>
      )}

      {notice && (
        <span role="status" style={{ color: '#15803d', fontSize: 12, width: '100%' }}>
          {notice}
        </span>
      )}
      {warn && (
        <span role="status" style={{ color: '#b45309', fontSize: 12, width: '100%' }}>
          {warn}
        </span>
      )}
      {error && (
        <span role="alert" style={{ color: '#b91c1c', fontSize: 12, width: '100%' }}>
          {error}
        </span>
      )}
    </div>
  )
}
