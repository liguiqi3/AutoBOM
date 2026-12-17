import React from 'react'

import { UNMATCHED_REASON_META, type UnmatchedReason } from '@autobom/core'

import { localeOf, translatorFor } from '@/i18n/language'
import { confidenceText, unmatchedReasonText } from '@/modules/matching'

// 仿真逐行差异里「基线」「草稿」两列的单元格：存的是那一行的首选（物料、分数、来源、置信），没有命中时是未匹配原因。
// 显示成「物料编码 · 分数 · 置信」，与仿真弹窗里的写法一致；物料名称放在悬停提示里。
// 「与真值表对不上」的行里另外记着这一边在哪一点上对不上（truthKind）：接在后面，标成红色。
// 这个组件不用任何客户端 hook：Payload 把它当服务端组件渲染时会把后台语言（i18n）作为属性传进来
type StoredSide = {
  topMaterialId?: string | null
  topMaterialCode?: string | null
  topMaterialName?: string | null
  topScore?: number | null
  topConfidence?: string | null
  unmatchedReason?: string | null
  candidateCount?: number
  truthKind?: string | null
}

const TRUTH_KINDS = ['expected_mismatch', 'category_conflict', 'no_candidate'] as const

export const SimulationSideCell = ({ cellData, i18n }: { cellData?: unknown; i18n?: { language?: string } }) => {
  const locale = localeOf(i18n?.language)
  const t = translatorFor(locale)
  const side = (cellData && typeof cellData === 'object' ? cellData : {}) as StoredSide
  // 原因代码不在核心包清单里时（旧数据）只显示「无」
  const known = side.unmatchedReason && Object.hasOwn(UNMATCHED_REASON_META, side.unmatchedReason)
  const reason = known ? unmatchedReasonText(side.unmatchedReason as UnmatchedReason, locale) : ''
  const confidence = side.topConfidence === 'high' || side.topConfidence === 'medium' || side.topConfidence === 'low' ? confidenceText(side.topConfidence, locale) : ''
  const truthKind = (TRUTH_KINDS as readonly string[]).includes(String(side.truthKind)) ? t(`rpt.truth.kind.${side.truthKind}`) : ''
  const main = side.topMaterialId
    ? `${side.topMaterialCode || side.topMaterialId}${side.topScore !== null && side.topScore !== undefined ? ` · ${side.topScore}` : ''}${confidence ? ` · ${confidence}` : ''}`
    : `${t('adm.sim.none')}${reason ? ` · ${reason}` : ''}`
  return (
    <span className="ab-sim-side" title={side.topMaterialName || side.topMaterialId || undefined}>
      {main}
      {truthKind && <span className="ab-sim-side__truth">{` · ${truthKind}`}</span>}
    </span>
  )
}
