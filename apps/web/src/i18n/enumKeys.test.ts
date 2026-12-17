import { readFileSync } from 'node:fs'
import path from 'node:path'

import { CONFIDENCE_META, SUBSTITUTE_SOURCES, UNMATCHED_REASONS } from '@autobom/core'
import { describe, expect, it } from 'vitest'

import {
  EXPORT_ALIGNMENTS,
  EXPORT_FIELD_CATALOG,
  EXPORT_FIELD_GROUPS,
  EXPORT_FILENAME_VARIABLES,
  EXPORT_ROW_MODES,
  EXPORT_ROW_STATUSES,
  EXPORT_SORT_OPTIONS,
  EXPORT_TEMPLATE_PRESETS,
  IMPORT_TARGET_FIELDS,
} from '@/modules/bom/client'
import { EVIDENCE_LABEL_KEYS, MATCHING_POLICY_PRESETS, MATCHING_STRATEGIES } from '@/modules/matching/client'
import { dictionaries } from './dictionaries'
import { ownDictionaryKeys } from './dictionaryBlocks'

// 动态拼出来的词典键的完整性守卫。dictionaryKeys.test.ts 只查以字面量调用的 t('键')；
// 按取值拼出来的（t(`et.rowMode.${mode}`)、translateOr(locale, `et.field.${item.key}`, …)）那里查不到，
// 缺了键界面上会直接显示键名（translateOr 的调用处会退回模块自带的叫法，但其余几种语言就没有了）。
// 这里把「拼键用的取值」从定义它们的常量上数出来，逐个核对六种语言里都有。
// 新增一类拼出来的键就在这里加一行；取值仍以各处定义它们的常量为准，不在这里另抄一份
const families: Array<[string, string[]]> = [
  ['et.group.<分组>', EXPORT_FIELD_GROUPS.map((group) => `et.group.${group}`)],
  ['et.rowMode.<行模式>', EXPORT_ROW_MODES.map((mode) => `et.rowMode.${mode}`)],
  ['et.sort.<排序>', EXPORT_SORT_OPTIONS.map((sort) => `et.sort.${sort}`)],
  ['et.align.<对齐>', EXPORT_ALIGNMENTS.map((align) => `et.align.${align}`)],
  ['status.<行状态>', [...EXPORT_ROW_STATUSES].map((status) => `status.${status}`)],
  ['et.field.<数据源>', EXPORT_FIELD_CATALOG.map((item) => `et.field.${item.key}`)],
  ['et.var.<文件名变量>', EXPORT_FILENAME_VARIABLES.map((item) => `et.var.${item.token.slice(1, -1)}`)],
  [
    'et.preset.<预设>.<名称与说明>',
    EXPORT_TEMPLATE_PRESETS.flatMap((preset) => [`et.preset.${preset.id}.name`, `et.preset.${preset.id}.description`]),
  ],
  [
    'mp.preset.<预设>.<名称与说明>',
    MATCHING_POLICY_PRESETS.flatMap((preset) => [`mp.preset.${preset.id}.name`, `mp.preset.${preset.id}.description`]),
  ],
  ['ip.targetField.<目标字段>', [...IMPORT_TARGET_FIELDS].map((field) => `ip.targetField.${field}`)],
  ['mp.trial.strategy.<策略>', MATCHING_STRATEGIES.map((strategy) => `mp.trial.strategy.${strategy}`)],
  ['rw.sub.source.<替代来源>', SUBSTITUTE_SOURCES.map((source) => `rw.sub.source.${source}`)],
  ['core.confidence.<置信分级>', Object.keys(CONFIDENCE_META).map((level) => `core.confidence.${level}`)],
  ['core.unmatched.<未匹配原因>', UNMATCHED_REASONS.map((reason) => `core.unmatched.${reason}`)],
  ['core.unmatchedHint.<未匹配原因>', UNMATCHED_REASONS.map((reason) => `core.unmatchedHint.${reason}`)],
  ['core.evidence.<候选依据>', EVIDENCE_LABEL_KEYS.map((name) => `core.evidence.${name}`)],
]

const OVERLAY_LOCALES = ['ja', 'fr', 'de', 'ko'] as const
// 日、法、德、韩是在英文基础上覆盖的：运行时的对象带着英文的全部键，缺一条也查不出来，要看源码里每种语言自己写下的键
const own = ownDictionaryKeys(readFileSync(path.resolve(process.cwd(), 'src/i18n/dictionaries.ts'), 'utf8'))

describe('拼出来的词典键齐全', () => {
  it.each(families)('%s', (_name, keys) => {
    expect(keys.length).toBeGreaterThan(0)
    const missing = keys.filter((key) => !dictionaries.zh[key] || !dictionaries.en[key])
    // 覆盖层缺了键会悄悄退回英文：这几种语言成了只有中英的界面，一并查出来
    const overlay = keys.flatMap((key) => OVERLAY_LOCALES.filter((locale) => !own[locale].has(key)).map((locale) => `${locale} ${key}`))
    expect({ missing, overlay }).toEqual({ missing: [], overlay: [] })
  })
})
