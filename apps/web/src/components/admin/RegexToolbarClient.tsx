'use client'

import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import React, { useEffect, useMemo, useState } from 'react'

import { useConfig } from '@payloadcms/ui'

// 客户端组件只能引用模块的浏览器入口：index.ts 带着集合配置，会把 Payload 拉进浏览器包
import { ResizableTable } from '@/components/ResizableTable'
import { execRegex } from '@/modules/rules/client'

import { CopyVersionButton, type CopyVersionLabels } from './CopyVersionButton'
import { useAdminLocale } from './useAdminLocale'

export type RegexVersionOption = { code: string; count: number; id: string; label: string; status: 'draft' | 'published' | 'archived' }

export type RegexToolbarLabels = CopyVersionLabels & {
  all: string
  benchDesc: string
  benchEmpty: string
  benchInput: string
  benchPick: string
  benchTitle: string
  draftHint: string
  lockedArchived: string
  lockedPublished: string
  newOperator: string
  version: string
}

type Operator = { extractType: string; flags: string; name: string; pattern: string }

// 算子库列表上方的工具条：按规则版本筛选（每个版本带算子条数与状态）、锁定版本的提示与「复制为新草稿」、
// 在当前版本下新建算子的入口，以及整版测试台——用这个版本里启用的算子逐条试跑同一段规格文本
export const RegexToolbarClient = ({
  canCreateDraft,
  canWrite,
  defaultVersionId,
  labels,
  versions,
}: {
  canCreateDraft: boolean
  canWrite: boolean
  defaultVersionId: string
  labels: RegexToolbarLabels
  versions: RegexVersionOption[]
}) => {
  const router = useRouter()
  const params = useSearchParams()
  const { config } = useConfig()
  const listHref = `${config.routes.admin}/collections/regex-patterns`
  // 与 Payload 过滤条件用的地址参数保持一致：where[ruleVersion][equals]=<id>
  const filterParam = 'where[ruleVersion][equals]'
  const activeId = params.get(filterParam) ?? ''
  const active = versions.find((version) => version.id === activeId) ?? null
  // 没选版本时测试台落在最新的草稿上（可直接编辑），没有草稿才落到最新版本
  const benchVersion = active ?? versions.find((version) => version.id === defaultVersionId) ?? null
  const copyLabels: CopyVersionLabels = labels

  return (
    <div className="ab-toolbar">
      <div className="ab-toolbar__row">
        <label className="ab-toolbar__field">
          <span>{labels.version}</span>
          <select
            onChange={(event) => {
              const id = event.target.value
              router.push(id ? `${listHref}?${encodeURIComponent(filterParam)}=${encodeURIComponent(id)}` : listHref)
            }}
            value={activeId}
          >
            <option value="">{labels.all}</option>
            {versions.map((version) => (
              <option key={version.id} value={version.id}>
                {version.label}
              </option>
            ))}
          </select>
        </label>
        {active?.status === 'draft' && canWrite && (
          <>
            <Link className="ab-toolbar__button ab-toolbar__button--primary" href={`${listHref}/create?ruleVersion=${encodeURIComponent(active.id)}`}>
              {labels.newOperator}
            </Link>
            <span className="ab-toolbar__hint">{labels.draftHint}</span>
          </>
        )}
        {active && active.status !== 'draft' && (
          <span className="ab-toolbar__notice" role="status">
            <span>{active.status === 'published' ? labels.lockedPublished : labels.lockedArchived}</span>
            {canCreateDraft && <CopyVersionButton compact labels={copyLabels} target="operators" versionCode={active.code} versionId={active.id} />}
          </span>
        )}
      </div>
      <RegexBench key={benchVersion?.id ?? 'none'} labels={labels} versionCode={benchVersion?.code ?? ''} versionId={benchVersion?.id ?? ''} />
    </div>
  )
}

// 整版测试台：输入一段 BOM 规格描述，用所选版本里启用的算子模拟片段提取（仅预览，不写库）。
// 每条算子的执行放在后台线程里并设超时，避免某个算子回溯严重时卡死页面。
// 父组件给这个组件加了以版本 ID 为键的 key：换版本时组件整个重建，样本与结果自然回到初始状态
const RegexBench = ({
  labels,
  versionCode,
  versionId,
}: {
  labels: RegexToolbarLabels
  versionCode: string
  versionId: string
}) => {
  const { t } = useAdminLocale()
  const [text, setText] = useState('CAP 22K2 5% 0805 2N2 50V')
  const [operators, setOperators] = useState<Operator[]>([])
  const [rows, setRows] = useState<{ name: string; pattern: string; segment: string; type: string }[]>([])

  useEffect(() => {
    if (!versionId) return undefined
    // 取这个版本里启用的算子；排序与导入时的优先级一致
    const query = new URLSearchParams({
      depth: '0',
      limit: '1000',
      sort: '-priority',
      where: JSON.stringify({ and: [{ ruleVersion: { equals: versionId } }, { enabled: { equals: true } }] }),
    })
    const controller = new AbortController()
    void fetch(`/api/regex-patterns?${query.toString()}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : { docs: [] }))
      .then((result: { docs?: Operator[] }) => setOperators(result.docs ?? []))
      .catch(() => undefined)
    return () => {
      controller.abort()
    }
  }, [versionId])

  useEffect(() => {
    let cancelled = false
    const trimmed = text.trim()
    // 输入过程中 debounce 一下；清空也在回调里处理，避免在副作用里同步更新状态
    const timer = setTimeout(() => {
      if (cancelled) return
      if (!trimmed || operators.length === 0) {
        setRows([])
        return
      }
      void Promise.all(operators.map((operator) => execRegex(operator.pattern, operator.flags || 'i', [trimmed]).then((outcome) => ({ operator, outcome })))).then(
        (items) => {
          // 样本或算子变了就丢弃这次的结果
          if (cancelled) return
          setRows(
            items.flatMap(({ operator, outcome }) => {
              if (outcome.state !== 'matched') return []
              // 完整命中作为片段；空片段（只匹配到位置）不算
              const segment = String(outcome.results[0]?.match ?? '').trim()
              return segment ? [{ name: operator.name, pattern: operator.pattern, segment, type: operator.extractType }] : []
            }),
          )
        },
      )
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [text, operators])

  const typeLabel = useMemo(() => (key: string) => t(`regex.type.${key}`), [t])

  return (
    <section className="ab-bench ab-bench--list">
      <div className="ab-bench__head">
        <h3>{labels.benchTitle}</h3>
        <p>{versionId ? `${labels.benchDesc}（${versionCode}）` : labels.benchPick}</p>
      </div>
      {versionId && (
        <>
          <input
            aria-label={labels.benchInput}
            className="ab-bench__input"
            onChange={(event) => setText(event.target.value)}
            placeholder={labels.benchInput}
            value={text}
          />
          <ResizableTable className="ab-bench__table-wrap" storageKey="admin.regex.test-runs">
            <table className="ab-bench__table">
              <thead>
                <tr>
                  <th>{t('regex.col.name')}</th>
                  <th>{t('regex.col.type')}</th>
                  <th>{t('regex.col.pattern')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.name}-${row.pattern}`}>
                    <td>{row.name}</td>
                    <td>{typeLabel(row.type)}</td>
                    <td className="mono">{row.segment}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td className="ab-bench__empty" colSpan={3}>
                      {text.trim() ? labels.benchEmpty : '\u00a0'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
        </>
      )}
    </section>
  )
}
