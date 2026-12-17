'use client'

import React, { useMemo, useState } from 'react'
import { ResizableTable } from '@/components/ResizableTable'

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
type Status = 'added' | 'changed' | 'removed' | 'same'
type Row = { key: string; status: Status; before?: JsonValue; after?: JsonValue; hasBefore: boolean; hasAfter: boolean }

// 文案由服务端的父组件按后台语言传进来：Payload 后台里没有应用自己的 I18nProvider
export type JsonCompareLabels = {
  field: string
  before: string
  after: string
  onlyChanged: string
  allFields: string
  noChange: string
  none: string
  // 带占位符的模板（{total} {added} {removed} {changed} {same}），替换在客户端做——
  // 服务端组件不能把函数当属性传给客户端组件
  summary: string
}

const isObject = (value: unknown): value is Record<string, JsonValue> => value !== null && typeof value === 'object' && !Array.isArray(value)
// 关系字段在快照里有时是 ID、有时是展开后的对象（例如触发人）。一边是 ID、另一边是带同一个 ID 的对象时算作没变
const relationId = (value: unknown) => (isObject(value) && typeof value.id === 'string' ? value.id : null)
const same = (a: unknown, b: unknown) => {
  if (a === b) return true
  const idA = relationId(a)
  const idB = relationId(b)
  if (idA && typeof b === 'string') return idA === b
  if (idB && typeof a === 'string') return idB === a
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}
const show = (value: unknown) => (value === undefined || value === null ? '' : JSON.stringify(value, null, 2))
const RANK: Record<Status, number> = { added: 0, removed: 1, changed: 2, same: 3 }

// 审计日志详情里的「变更前后对比」：按顶层字段逐个比对，有变化的排前面并标出新增、移除还是修改
export const JsonCompare = ({ after, before, labels }: { after?: unknown; before?: unknown; labels: JsonCompareLabels }) => {
  const [onlyChanged, setOnlyChanged] = useState(true)

  const hasObjects = isObject(before) || isObject(after)
  const rows = useMemo<Row[]>(() => {
    if (!hasObjects) return []
    const left = isObject(before) ? before : {}
    const right = isObject(after) ? after : {}
    return [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .map((key): Row => {
        const hasBefore = key in left
        const hasAfter = key in right
        const status: Status = !hasBefore ? 'added' : !hasAfter ? 'removed' : same(left[key], right[key]) ? 'same' : 'changed'
        return { key, status, before: left[key], after: right[key], hasBefore, hasAfter }
      })
      .sort((a, b) => RANK[a.status] - RANK[b.status] || a.key.localeCompare(b.key))
  }, [after, before, hasObjects])

  if (!hasObjects) return <p className="ab__empty">{labels.none}</p>

  const counts = {
    total: rows.length,
    added: rows.filter((row) => row.status === 'added').length,
    removed: rows.filter((row) => row.status === 'removed').length,
    changed: rows.filter((row) => row.status === 'changed').length,
    same: rows.filter((row) => row.status === 'same').length,
  }
  const visible = onlyChanged ? rows.filter((row) => row.status !== 'same') : rows
  const summary = (Object.keys(counts) as (keyof typeof counts)[]).reduce((text, name) => text.replaceAll(`{${name}}`, String(counts[name])), labels.summary)

  return (
    <div className="ab-cmp">
      <div className="ab-cmp__bar">
        <span className="ab__row-note">{summary}</span>
        <label className="ab-cmp__toggle">
          <input checked={!onlyChanged} onChange={(event) => setOnlyChanged(!event.target.checked)} type="checkbox" />
          {labels.allFields}
        </label>
      </div>
      <ResizableTable className="ab-cmp__scroll" storageKey="admin.audit.changes">
        <table className="ab-cmp__table">
          <thead>
            <tr>
              <th>{labels.field}</th>
              <th>{labels.before}</th>
              <th>{labels.after}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr className={`ab-cmp__row ab-cmp__row--${row.status}`} key={row.key}>
                <td className="ab-cmp__key">
                  <span className={`ab-pill ab-pill--${row.status === 'added' ? 'ok' : row.status === 'removed' ? 'danger' : row.status === 'changed' ? 'warn' : ''}`}>
                    {row.status === 'added' ? '+ ' : row.status === 'removed' ? '− ' : row.status === 'changed' ? '~ ' : ''}
                    {row.key}
                  </span>
                </td>
                <td>
                  <pre>{row.hasBefore ? show(row.before) || String(row.before) : '—'}</pre>
                </td>
                <td>
                  <pre>{row.hasAfter ? show(row.after) || String(row.after) : '—'}</pre>
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td className="ab__empty" colSpan={3}>
                  {labels.noChange}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ResizableTable>
    </div>
  )
}
