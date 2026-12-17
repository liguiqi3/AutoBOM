'use client'

import { useRouter } from 'next/navigation'
import React, { useEffect, useState } from 'react'

import { ConfirmActionButton, type ConfirmActionLabels } from './ConfirmActionButton'

// 数据维护页的交互部分：发起一轮人工维护（扫描 / 回收 / 清理），以及有记录在排队或执行时自动刷新页面。
// 请求都发往 POST /api/admin/maintenance/runs；受理之后刷新服务端页面，记录的进度靠自动刷新跟

export const requestMaintenanceKind = async (input: { kind: 'storage_scan' | 'storage_sweep' | 'retention'; confirm: boolean }) => {
  const response = await fetch('/api/admin/maintenance/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input.confirm ? { kind: input.kind, confirm: true } : { kind: input.kind }),
  })
  const body = (await response.json().catch(() => ({}))) as { message?: string }
  if (!response.ok) throw new Error(body.message || '')
}

export const MaintenanceRunButton = ({
  kind,
  label,
  busyLabel,
  failedLabel,
  confirm = false,
  disabled = false,
}: {
  kind: 'storage_scan' | 'storage_sweep' | 'retention'
  label: string
  busyLabel: string
  failedLabel: string
  confirm?: boolean
  disabled?: boolean
}) => {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async () => {
    setBusy(true)
    setError('')
    try {
      await requestMaintenanceKind({ kind, confirm })
      router.refresh()
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : failedLabel)
    } finally {
      setBusy(false)
    }
  }

  return (
    <span style={{ alignItems: 'center', display: 'inline-flex', gap: 6 }}>
      <button className="ab__link" data-testid={`maintenance-run-${kind}`} disabled={busy || disabled} onClick={() => void run()} type="button">
        {busy ? busyLabel : label}
      </button>
      {error && (
        <span role="alert" style={{ color: 'var(--danger)', fontSize: 12 }}>
          {error}
        </span>
      )}
    </span>
  )
}

// 回收孤儿对象：过了确认框才提交（带 confirm）。确认框的 onConfirm 是函数，不能由服务端页面直接传给客户端组件
// （2026-12-05 端到端实测：页面上一有可回收的对象，整页就是服务器错误），所以在这里包一层、由本组件自己提供
export const MaintenanceSweepButton = ({ labels }: { labels: ConfirmActionLabels }) => (
  <ConfirmActionButton labels={labels} onConfirm={() => requestMaintenanceKind({ kind: 'storage_sweep', confirm: true })} />
)

// 有记录在排队或执行时每 3 秒刷新一次页面，直到这一轮结束
export const MaintenanceRefresher = ({ active }: { active: boolean }) => {
  const router = useRouter()
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => router.refresh(), 3000)
    return () => clearInterval(timer)
  }, [active, router])
  return null
}
