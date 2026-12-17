'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import type { QuotableBom } from '@/modules/quotation/client'
import { useT } from '@/i18n/I18nProvider'

type RunResult = { bomFileId: string; quotationId?: string; created?: boolean; error?: string }
type RunState = { id: string; status: 'queued' | 'running' | 'completed' | 'failed'; total: number; done: number; failed: number; results: RunResult[]; errorMessage: string | null }

// 批量报价面板：勾选一批匹配完成的 BOM，各生成一份草稿报价单。提交后在 quotation-queue 上逐份处理，
// 这里轮询任务进度，完成后列出每份的结果；地址上带 run=<任务号> 时刷新页面也接着看同一个任务
export const QuotationBatchPanel = ({ candidates, initialRunId }: { candidates: QuotableBom[]; initialRunId?: string }) => {
  const t = useT()
  const router = useRouter()
  const [customerId, setCustomerId] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [run, setRun] = useState<RunState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(Boolean(initialRunId))
  // 正在轮询的任务号：同一个任务只轮询一次
  const watched = useRef('')

  const visible = customerId ? candidates.filter((item) => item.customerId === customerId) : candidates
  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]))

  // 轮询任务进度；结束后刷新列表（新生成的报价单出现在下面）。只用到 setState 与 ref，不依赖渲染期的值
  const watch = (id: string) => {
    if (watched.current === id) return
    watched.current = id
    setBusy(true)
    const timer = setInterval(async () => {
      try {
        const response = await fetch(`/api/quotation-runs/${id}`)
        const result = (await response.json().catch(() => ({}))) as { success?: boolean; run?: RunState }
        if (!response.ok || !result.run) {
          clearInterval(timer)
          setBusy(false)
          setError(t('qt.batch.failed'))
          return
        }
        setRun(result.run)
        if (result.run.status === 'completed' || result.run.status === 'failed') {
          clearInterval(timer)
          setBusy(false)
          setSelected([])
          router.refresh()
        }
      } catch {
        // 网络抖动时下一轮再试
      }
    }, 1500)
  }

  // 页面带着任务号打开（刷新或从别处回来）：接着看它的进度
  useEffect(() => {
    if (initialRunId) watch(initialRunId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const start = async () => {
    if (selected.length === 0) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/quotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bomFileIds: selected }),
      })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; runId?: string }
      if (!response.ok || !result.success || !result.runId) throw new Error(result.message || t('qt.batch.failed'))
      // 地址上记下任务号：刷新之后还能接着看
      window.history.replaceState(null, '', `/quotations?run=${result.runId}`)
      watch(result.runId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('qt.batch.failed'))
      setBusy(false)
    }
  }

  return (
    <section className="panel" style={{ marginBottom: 13 }}>
      <h3>{t('qt.batch.title')}</h3>
      <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{t('qt.batch.desc')}</p>

      {run && (
        <div className="card" style={{ marginBottom: 10, padding: 10 }}>
          {busy ? (
            <p style={{ margin: 0 }}>{t('qt.batch.running').replace('{done}', String(run.done)).replace('{total}', String(run.total))}</p>
          ) : (
            <p style={{ margin: 0 }}>
              {t('qt.batch.done')
                .replace('{created}', String(run.results.filter((item) => item.created).length))
                .replace('{existing}', String(run.results.filter((item) => !item.created && item.quotationId).length))
                .replace('{failed}', String(run.failed))}
              {run.status === 'failed' && run.errorMessage ? ` ${run.errorMessage}` : ''}
            </p>
          )}
          {run.results.length > 0 && (
            <ul style={{ fontSize: 12, margin: '8px 0 0', paddingLeft: 18, maxHeight: 180, overflow: 'auto' }}>
              {run.results.map((item) => {
                const bom = candidates.find((entry) => entry.id === item.bomFileId)
                return (
                  <li key={item.bomFileId}>
                    {bom?.versionLabel || item.bomFileId}
                    {item.quotationId ? (
                      <>
                        {' '}
                        <Link href={`/quotations/${item.quotationId}`}>{t('qt.batch.open')}</Link>
                        {!item.created ? ` · ${t('qt.batch.existing')}` : ''}
                      </>
                    ) : (
                      <span className="muted"> · {item.error}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {!busy && (
        <>
          <div className="filter-bar" style={{ marginBottom: 8 }}>
            <div className="field">
              <label htmlFor="qt-batch-customer">{t('qt.batch.customer')}</label>
              <select id="qt-batch-customer" onChange={(event) => setCustomerId(event.target.value)} value={customerId}>
                <option value="">{t('common.all')}</option>
                {candidates.map((item) => item.customerId).filter((id, index, all) => all.indexOf(id) === index).map((id) => (
                  <option key={id} value={id}>{candidates.find((item) => item.customerId === id)?.customerName || id}</option>
                ))}
              </select>
            </div>
          </div>
          {visible.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>{t('qt.batch.none')}</p>
          ) : (
            <ResizableTable storageKey="quotations.batch.boms" style={{ maxHeight: 260 }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 28 }}>
                      <input
                        aria-label={t('qt.batch.selectAll')}
                        checked={visible.length > 0 && visible.every((item) => selected.includes(item.id))}
                        onChange={() => setSelected(visible.every((item) => selected.includes(item.id)) ? [] : visible.map((item) => item.id))}
                        type="checkbox"
                      />
                    </th>
                    <th>{t('run.col.bom')}</th>
                    <th>{t('field.customer')}</th>
                    <th>{t('rq.col.project')}</th>
                    <th>{t('qt.col.items')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <input checked={selected.includes(item.id)} onChange={() => toggle(item.id)} type="checkbox" />
                      </td>
                      <td style={{ maxWidth: 280 }} title={item.versionLabel}>
                        <Link href={`/bom/${item.id}`}>{item.versionLabel}</Link>
                      </td>
                      <td>{item.customerName}</td>
                      <td title={item.projectName || undefined}>{item.projectName || <span className="muted">—</span>}</td>
                      <td className="mono-num">{item.rowCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ResizableTable>
          )}
          <div style={{ alignItems: 'center', display: 'flex', gap: 10, marginTop: 10 }}>
            <button className="button primary" disabled={selected.length === 0} onClick={start} type="button">
              {t('qt.batch.run')}
            </button>
            <span className="muted" style={{ fontSize: 12 }}>{t('qt.batch.selected').replace('{n}', String(selected.length))}</span>
          </div>
        </>
      )}
      {error && (
        <p role="alert" style={{ color: 'var(--danger)', fontSize: 13, margin: '8px 0 0' }}>{error}</p>
      )}
    </section>
  )
}
