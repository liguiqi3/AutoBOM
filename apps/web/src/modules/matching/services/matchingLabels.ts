import { CONFIDENCE_META, UNMATCHED_REASON_META, type CandidateEvidence, type ConfidenceLevel, type UnmatchedReason } from '@autobom/core'

import type { Locale } from '@/i18n/config'
import { translateOr } from '@/i18n/bilingual'
import { translate } from '@/i18n/dictionaries'

// 匹配结果里「核心包只带中英两种叫法」的几样文字，按界面语言取：置信分级、未匹配原因（叫法与提示）、候选依据。
// 叫法在词典里（core.confidence.* / core.unmatched.* / core.unmatchedHint.* / core.evidence.*）；
// 词典里没有的键退回核心包自带的中文或英文，界面上不会露出键名。
// 零 Node / 数据库依赖：BOM 详情页、复核台在浏览器里直接用；运行详情页与报表页在服务端用

export const confidenceText = (level: ConfidenceLevel, locale: Locale): string =>
  translateOr(locale, `core.confidence.${level}`, CONFIDENCE_META[level].labelZh, CONFIDENCE_META[level].labelEn)

export const unmatchedReasonText = (reason: UnmatchedReason, locale: Locale): string =>
  translateOr(locale, `core.unmatched.${reason}`, UNMATCHED_REASON_META[reason].labelZh, UNMATCHED_REASON_META[reason].labelEn)

export const unmatchedHintText = (reason: UnmatchedReason, locale: Locale): string =>
  translateOr(locale, `core.unmatchedHint.${reason}`, UNMATCHED_REASON_META[reason].hintZh, UNMATCHED_REASON_META[reason].hintEn)

// 候选依据在词典里的键名（core.evidence.<名>），按依据的种类列全；词典完整性用例按它逐个核对
export const EVIDENCE_LABEL_KEYS = [
  'truthHit',
  'pnExact',
  'pnAlias',
  'pnFuzzy',
  'paramMatch',
  'gear',
  'descriptor',
  'package',
  'classification',
  'truthConfirmed',
  'truthConflict',
  'manufacturer',
  // 与别的规格不同的候选同分（「并列」，是哪几只写在依据的补充信息里）
  'tied',
] as const

const fill = (template: string, values: Record<string, string>) => {
  let text = template
  for (const [name, value] of Object.entries(values)) text = text.split(`{${name}}`).join(value)
  return text
}

// 候选依据（「真值表命中」「PN 模糊 85%」「关参一致 3/3」这些）。核心包生成的依据是一段拼好的中文，里面带着数值；
// 这里按「种类 + 中文原文的固定写法」认出是哪一种、取出数值，再按界面语言重新拼。
// 认不出来的（核心包以后新增的写法、词典里还没有的键）原样显示，不丢信息
export const evidenceText = (item: CandidateEvidence, locale: Locale): string => {
  // 词典里没有这个键时返回 null，调用处退回原文
  const say = (key: string, values: Record<string, string> = {}): string | null => {
    const template = translate(locale, `core.evidence.${key}`)
    return template === `core.evidence.${key}` ? null : fill(template, values)
  }
  const after = (prefix: string) => (item.label.startsWith(prefix) ? item.label.slice(prefix.length) : '')
  switch (item.kind) {
    case 'truth': {
      const category = after('真值确认 ')
      const text =
        item.label === '真值表命中'
          ? say('truthHit')
          : item.label === '真值类别冲突'
            ? say('truthConflict')
            : category
              ? say('truthConfirmed', { category })
              : null
      return text ?? item.label
    }
    case 'pn_exact':
      return (item.label === 'PN 精确匹配' ? say('pnExact') : null) ?? item.label
    case 'pn_alias':
      return (item.label === 'PN 别名命中' ? say('pnAlias') : null) ?? item.label
    case 'pn_fuzzy': {
      const percent = /^PN 模糊 (\d+(?:\.\d+)?)%$/.exec(item.label)?.[1]
      return (percent ? say('pnFuzzy', { n: percent }) : null) ?? item.label
    }
    case 'param_match': {
      const counts = /^关参一致 (\d+)\/(\d+)$/.exec(item.label)
      return (counts ? say('paramMatch', { matched: counts[1], effective: counts[2] }) : null) ?? item.label
    }
    case 'gear':
      return (item.label === '档位邻近回退' ? say('gear') : null) ?? item.label
    case 'descriptor': {
      const keyword = after('描述词 ')
      return (keyword ? say('descriptor', { keyword }) : null) ?? item.label
    }
    case 'package': {
      const pkg = after('封装 ')
      return (pkg ? say('package', { package: pkg }) : null) ?? item.label
    }
    case 'classification': {
      const rule = after('规则 ')
      return (rule ? say('classification', { rule }) : null) ?? item.label
    }
    case 'manufacturer': {
      const manufacturer = after('优选 ')
      return (manufacturer ? say('manufacturer', { manufacturer }) : null) ?? item.label
    }
    case 'tied':
      return (item.label === '并列' ? say('tied') : null) ?? item.label
    default:
      return item.label
  }
}

// 匹配依据摘要（候选上的 reasonSummary）：匹配时 simpleMatcher 按固定句式拼出的中文句子，可能用「；」追加了几个短句。
// 显示与导出时按界面语言重拼：每一段按句式认出来就取词典里的同一种说法（reason.*），数值、料号、类别名这些数据原样放回；
// 认不出的段落原样保留。核心包以后新增句式要在这里补一条，否则界面与导出里那一段显示中文
export const REASON_SUMMARY_KEYS = [
  'pnExact',
  'pnAlias',
  'pnFuzzy',
  'fullParams',
  'partialParams',
  'gear',
  'keyword',
  'truth',
  'preferredMfr',
  'truthConflict',
  'ruleHit',
  'truthCategory',
] as const

const REASON_PATTERNS: ReadonlyArray<{ pattern: RegExp; key: string; names: readonly string[] }> = [
  { pattern: /^PN匹配结果：制造商 PN 别名精确匹配 (.+)$/, key: 'reason.pnAlias', names: ['pn'] },
  { pattern: /^PN匹配结果：制造商 PN 精确匹配 (.+)$/, key: 'reason.pnExact', names: ['pn'] },
  { pattern: /^PN匹配结果：制造商 PN 模糊匹配 (.+?) -> (.+?)，相似度 (.+)%$/, key: 'reason.pnFuzzy', names: ['from', 'to', 'score'] },
  { pattern: /^全关参绝对精准匹配：(\d+)\/(\d+) 个关参一致$/, key: 'reason.fullParams', names: ['matched', 'total'] },
  { pattern: /^非全关参相对精准匹配：(\d+)\/(\d+) 个有效关参一致$/, key: 'reason.partialParams', names: ['matched', 'total'] },
  { pattern: /^以设定关参档位的查询结果：(.+?) (.+?) 无精确匹配，邻近档位 (.+)$/, key: 'reason.gear', names: ['family', 'raw', 'snapped'] },
  { pattern: /^描述关键词匹配：(.+?) → (.+?)，封装 (.+)$/, key: 'reason.keyword', names: ['keyword', 'fragments', 'package'] },
  { pattern: /^真值库历史确认物料：(.+)$/, key: 'reason.truth', names: ['signature'] },
  { pattern: /^优选制造商 (.+)$/, key: 'reason.preferredMfr', names: ['name'] },
  { pattern: /^真值库类别 (.+?) 与物料类别 (.+?) 冲突，已降权$/, key: 'reason.truthConflict', names: ['category', 'materialCategory'] },
  { pattern: /^规则命中 (.+)$/, key: 'reason.ruleHit', names: ['name'] },
  { pattern: /^真值库确认类别 (.+)$/, key: 'reason.truthCategory', names: ['category'] },
]

export const reasonSummaryText = (summary: string | null | undefined, locale: Locale): string => {
  if (!summary) return ''
  return summary
    .split('；')
    .map((part) => {
      for (const { pattern, key, names } of REASON_PATTERNS) {
        const match = pattern.exec(part)
        if (!match) continue
        const template = translate(locale, key)
        if (template === key) break
        return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (raw, name: string) => {
          const index = names.indexOf(name)
          return index >= 0 && match[index + 1] !== undefined ? match[index + 1] : raw
        })
      }
      return part
    })
    .join(locale === 'zh' || locale === 'ja' ? '；' : '; ')
}
