'use client'

import { useEffect, useMemo, useState } from 'react'

import {
  extractParameterHints,
  inferParamType,
  NORMALIZABLE_PARAM_TYPES,
  PARAM_TYPE_KEYWORDS,
  RAW_PARAM_TYPES,
} from '@autobom/importers/shared/param-extract'

import { formatParameterValue } from '@/lib/utils/format'
import { useLocale, useT } from '@/i18n/I18nProvider'
// 客户端组件只能引用模块的浏览器入口
import { captureGroupNames, execRegex, type ExecOutcome, regexStarHeight } from '@/modules/rules/client'

const DEFAULT_SAMPLES = ['贴片电容 0402 100nF 50V X7R', '芯片电阻 0603 22K2 5%', '功率电感 4U7 20%'].join('\n')

// 按键名从参数提示里取值：写入哪一类由算子名称推断出的类型决定
const hintOf = (input: Parameters<typeof extractParameterHints>[0], key: string) => {
  const value = (extractParameterHints(input) as Record<string, unknown>)[key]
  return value === undefined || value === null ? '' : String(value)
}

// 正则预览：贴几行样本，即时看到命中位置、各分组，以及「导入时这个算子实际提取成什么」。
// 提取结果调用导入器的同一份实现，所以预览看到的就是导入时得到的。
// 新建/编辑算子与个人规则的表单里都放这一个组件
export const RegexPreview = ({ name, pattern, flags }: { name: string; pattern: string; flags: string }) => {
  const t = useT()
  const locale = useLocale()
  const [samples, setSamples] = useState(DEFAULT_SAMPLES)
  // 执行结果连同它对应的那组输入（正则、flags、样本）一起保存
  const [result, setResult] = useState<{ key: string; outcome: ExecOutcome } | null>(null)

  // 每行截到 200 个字符：预览只需要看命中位置，过长的样本徒增回溯风险
  const lines = useMemo(
    () => samples
      .split(/\r?\n/)
      .map((line) => line.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 10),
    [samples],
  )
  // 当前输入的标识。只有与它完全一致的执行结果才被采用：
  // 样本换成了会触发灾难性回溯的内容、而手里还是旧样本的「顺利执行」结果时，不能拿旧结果放行主线程上的提取
  const requestKey = JSON.stringify([pattern, flags, lines])
  const outcome = result && result.key === requestKey ? result.outcome : null

  useEffect(() => {
    let cancelled = false
    const key = requestKey
    // 输入过程中 debounce 一下，不必每敲一个字符都执行；清空也在回调里处理，避免在副作用里同步更新状态
    const timer = setTimeout(() => {
      if (cancelled) return
      if (!pattern.trim()) {
        setResult(null)
        return
      }
      void execRegex(pattern, flags, lines).then((execOutcome) => {
        if (!cancelled) setResult({ key, outcome: execOutcome })
      })
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [requestKey, pattern, flags, lines])

  const trimmedName = name.trim()
  const type = trimmedName ? inferParamType(trimmedName) : null
  // 导入时真正会写入参数提示的类型：归一化后写入的，以及按原文写入的；封装与通用正则当前不写入
  const effective = type ? NORMALIZABLE_PARAM_TYPES.includes(type) || RAW_PARAM_TYPES.includes(type) : false
  const groupNames = useMemo(() => captureGroupNames(pattern), [pattern])

  // 提取值：带用户正则的提取只在后台线程已经在「同一组输入」上顺利执行过之后才算（outcome 非空即如此），
  // 避免灾难性回溯冻结页面
  const extracted = useMemo(() => {
    if (!type || !effective || !outcome || outcome.state !== 'matched') return null
    return lines.map((text) => ({
      builtin: hintOf({ text }, type),
      value: hintOf({ text, patterns: [{ name: trimmedName, pattern, flags }] }, type),
    }))
  }, [type, effective, outcome, lines, trimmedName, pattern, flags])

  const typeLabel = (key: string) => t(`regex.type.${key}`)
  const keywords = PARAM_TYPE_KEYWORDS.map(([keyword, keywordType]) => (locale === 'zh' ? keyword : `${keyword} (${keywordType})`)).join(' · ')
  const typeTone = !type ? '' : effective ? 'ok' : 'warn'
  const typeNote = !type
    ? t('regex.preview.typeEmpty')
    : type === 'regex'
      ? `${t('regex.preview.typeRegex')}：${keywords}`
      : !effective
        ? t('regex.preview.typePackage')
        : NORMALIZABLE_PARAM_TYPES.includes(type)
          ? t('regex.preview.typeNormal')
          : t('regex.preview.typeRaw')

  return (
    <div className="regex-preview">
      <div className="regex-preview-source">
        <label className="field">
          <span className="regex-preview-title">{t('regex.preview.title')}</span>
          <span className="muted regex-preview-caption">{t('regex.preview.sampleLabel')}</span>
          <textarea
            aria-label={t('regex.preview.sampleLabel')}
            onChange={(event) => setSamples(event.target.value)}
            rows={5}
            value={samples}
          />
        </label>
        <p className={`regex-preview-note ${typeTone}`}>
          <strong>{t('regex.preview.typeTitle')}</strong>
          {type ? `：${typeLabel(type)}（${type}）` : ''}
          {' · '}
          {typeNote}
        </p>
        {pattern.trim() && regexStarHeight(pattern) >= 2 && <p className="regex-preview-note warn">{t('regex.preview.backtrack')}</p>}
      </div>

      <div className="regex-preview-results" aria-live="polite">
        {!pattern.trim() && <p className="muted regex-preview-caption">{t('regex.preview.idle')}</p>}
        {outcome?.state === 'invalid' && (
          <p className="regex-preview-note err">
            {t('regex.preview.invalid')}
            {outcome.error ? `：${outcome.error}` : ''}
          </p>
        )}
        {outcome?.state === 'timeout' && <p className="regex-preview-note err">{t('regex.preview.timeout')}</p>}
        {outcome?.state === 'unavailable' && <p className="regex-preview-note warn">{t('regex.preview.unavailable')}</p>}
        {pattern.trim() && outcome?.state === 'matched' && (
          <ul className="regex-preview-list">
            {lines.map((text, lineIndex) => {
              const match = outcome.results[lineIndex]
              const extraction = extracted?.[lineIndex]
              return (
                <li className="regex-preview-line" key={`${lineIndex}-${text.slice(0, 24)}`}>
                  <div className="regex-preview-text">
                    {match ? (
                      <>
                        {text.slice(0, match.index)}
                        <mark>{text.slice(match.index, match.end)}</mark>
                        {text.slice(match.end)}
                      </>
                    ) : (
                      text
                    )}
                  </div>
                  {!match ? (
                    <div className="muted regex-preview-caption">{t('regex.preview.noMatch')}</div>
                  ) : (
                    <>
                      <div className="regex-preview-meta">
                        <span className="regex-preview-tag">{t('regex.preview.hit')}</span>
                        <span className="mono">{match.match}</span>
                        <span className="muted">{t('regex.preview.position').replace('{start}', String(match.index + 1)).replace('{end}', String(match.end))}</span>
                        {match.groups.map((value, groupIndex) => (
                          <span className="mono muted" key={groupIndex}>
                            {groupNames[groupIndex] || t('regex.preview.group').replace('{n}', String(groupIndex + 1))}：{value ?? '∅'}
                          </span>
                        ))}
                      </div>
                      {effective && extraction && (
                        <div className="regex-preview-meta">
                          {extraction.builtin ? (
                            <span className="muted">{t('regex.preview.builtin').replace('{value}', formatParameterValue(extraction.builtin))}</span>
                          ) : extraction.value ? (
                            <span className="regex-preview-value">{t('regex.preview.extract').replace('{value}', formatParameterValue(extraction.value))}</span>
                          ) : (
                            <span className="muted">{t('regex.preview.unparsed')}</span>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
