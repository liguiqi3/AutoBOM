import React from 'react'

import { labelColon } from '@/i18n/format'
import { localeOf, translatorFor } from '@/i18n/language'

// 仿真逐行差异里「真值表」一格的单元格：只有「与真值表对不上」的行有内容——命中的真值记录给了什么类别、绑了哪个期望物料。
// 差异行上是空的，这一格什么都不显示。这个组件不用任何客户端 hook：Payload 把它当服务端组件渲染时会把后台语言（i18n）作为属性传进来
type StoredTruth = {
  category?: string | null
  expectedMaterial?: { id?: string; code?: string; name?: string } | null
}

export const SimulationTruthCell = ({ cellData, i18n }: { cellData?: unknown; i18n?: { language?: string } }) => {
  const locale = localeOf(i18n?.language)
  const t = translatorFor(locale)
  const truth = (cellData && typeof cellData === 'object' ? cellData : null) as StoredTruth | null
  if (!truth) return null
  return (
    <span className="ab-sim-truth">
      {truth.category && <span>{`${t('adm.benchmark.colCategory')}${labelColon(locale)}${truth.category}`}</span>}
      {truth.expectedMaterial?.code && (
        <span title={truth.expectedMaterial.name || truth.expectedMaterial.code}>
          {`${t('feat.truth-tables.s3.title')}${labelColon(locale)}${truth.expectedMaterial.code}`}
        </span>
      )}
    </span>
  )
}
