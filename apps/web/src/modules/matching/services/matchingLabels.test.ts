import { CONFIDENCE_META, UNMATCHED_REASON_META, UNMATCHED_REASONS, buildCandidateEvidence, tiedEvidence, type CandidateEvidence, type ConfidenceLevel, type UnmatchedReason } from '@autobom/core'
import { describe, expect, it } from 'vitest'

import type { Locale } from '@/i18n/config'
import { LOCALES } from '@/i18n/config'
import { confidenceText, evidenceText, unmatchedHintText, unmatchedReasonText } from './matchingLabels'

// 置信分级、未匹配原因、候选依据按界面语言取词的核对。
// 候选依据最要紧的一条：中文界面上显示的必须与核心包写进候选里的原文逐字相同——
// 取词是按「种类 + 中文原文的固定写法」认的，核心包改了拼法而这里没跟上，中文界面不能跟着变
const locales = LOCALES as readonly Locale[]
// 不用汉字的语言：这些语言里的叫法不能残留中文（日文本身用汉字，不在此列）
const nonCjkLocales: readonly Locale[] = locales.filter((locale) => locale !== 'zh' && locale !== 'ja')
const CJK = /[\u3400-\u9fff]/

// 让核心包真的跑一遍 buildCandidateEvidence，拿到它实际写出的依据，而不是在用例里手写一遍原文
const evidenceOf = (matchSource: string, scoreBreakdown: Record<string, unknown>) =>
  buildCandidateEvidence({ matchSource: matchSource as never, score: 90, scoreBreakdown })

// [核心包写出的原文, 候选的 matchSource, 得分构成, 叫法里带着的数值, 核心包另放在 detail 里的补充信息]
const samples: Array<[string, string, Record<string, unknown>, string, string]> = [
  ['真值表命中', 'truth', { truth: 10, signature: 'ExampleWorks|^C\\d+$|电容|0603' }, '', 'ExampleWorks|^C\\d+$|电容|0603'],
  ['PN 精确匹配', 'pn', { pn: 40, matchedPN: 'GRM188R71H104KA93D' }, '', 'GRM188R71H104KA93D'],
  ['PN 别名命中', 'pn', { pnAlias: 35, matchedPN: 'ALIAS-001' }, '', 'ALIAS-001'],
  ['PN 模糊 87%', 'pn', { pnFuzzy: 87, matchedPN: 'GRM188R71H104KA93' }, '87', 'GRM188R71H104KA93'],
  ['关参一致 3/4', 'precise', { parameterMatch: 30, matchedParameters: 3, effectiveParameters: 4, legacyRule: '全关参绝对精准匹配' }, '3/4', '全关参绝对精准匹配'],
  ['档位邻近回退', 'gear', { gear: { family: 'E96', original: '10.2k', snapped: ['10k', '10.5k'] } }, '', '10.2k → 10k/10.5k'],
  ['描述词 X7R', 'descriptor', { descriptor: { typeKeyword: 'X7R', packageVariants: ['0603'] } }, 'X7R', '0603'],
  ['封装 0603', 'precise', { packageMatch: { material: '0603', bonus: 5 } }, '0603', ''],
  ['规则 MLCC-Class2', 'rule', { ruleHit: { rule: 'MLCC-Class2', bonus: 8 } }, 'MLCC-Class2', ''],
  ['真值确认 MLCC', 'precise', { truthCategoryConfirmed: true, truthCategory: 'MLCC', truthCategoryBoost: 6 }, 'MLCC', ''],
  ['真值类别冲突', 'precise', { truthCategoryConflict: true, truthCategory: 'Resistor', truthCategoryDemotion: 5 }, '', 'Resistor'],
  ['优选 Murata', 'precise', { preferredManufacturer: { manufacturer: 'Murata', bonus: 4 } }, 'Murata', ''],
]
const built = samples.map(([label, source, breakdown, embedded, detail]) => ({
  label,
  embedded,
  detail,
  item: evidenceOf(source, breakdown).find((entry) => entry.label === label) as CandidateEvidence | undefined,
}))

describe('候选依据按界面语言取词', () => {
  it('十二种依据核心包都写得出来（下面几条按它逐个核对）', () => {
    expect(built.filter((sample) => !sample.item).map((sample) => sample.label)).toEqual([])
  })

  it.each(samples.map(([label], index) => [label, index] as const))('核心包写出的「%s」：中文界面逐字相同', (_label, index) => {
    const { item } = built[index]
    expect(item).toBeDefined()
    expect(evidenceText(item as CandidateEvidence, 'zh')).toBe(built[index].label)
  })

  it.each(samples.map(([label], index) => [label, index] as const))(
    '核心包写出的「%s」：其余语言不露出键名，不用汉字的语言里没有汉字，叫法里带着的数值还在',
    (_label, index) => {
      const { item, embedded } = built[index]
      expect(item).toBeDefined()
      for (const locale of locales.filter((one) => one !== 'zh')) {
        const text = evidenceText(item as CandidateEvidence, locale)
        expect(text, `${locale}`).not.toContain('core.evidence.')
        expect(text.trim(), `${locale}`).not.toBe('')
        if (embedded) expect(text, `${locale}`).toContain(embedded)
        if (nonCjkLocales.includes(locale)) expect(text, `${locale}`).not.toMatch(CJK)
      }
    },
  )

  it('补充信息（命中的料号、规格、规则名）核心包另放在 detail 里，取词只翻叫法、不动 detail', () => {
    expect(built.map((sample) => sample.item?.detail ?? '').sort()).toEqual(samples.map(([, , , , detail]) => detail).sort())
  })

  it('英文叫法十二种各不相同，不串种', () => {
    const en = built.map((sample) => evidenceText(sample.item as CandidateEvidence, 'en'))
    expect(new Set(en).size).toBe(built.length)
  })

  it('认不出的写法原样显示：种类对得上但写法变了', () => {
    expect(evidenceText({ kind: 'package', label: '封装' }, 'en')).toBe('封装')
    expect(evidenceText({ kind: 'pn_fuzzy', label: 'PN 模糊 八成' }, 'en')).toBe('PN 模糊 八成')
    expect(evidenceText({ kind: 'truth', label: '真值表' }, 'en')).toBe('真值表')
  })

  it('认不出的写法原样显示：种类是以后才加的', () => {
    expect(evidenceText({ kind: 'future_kind' as never, label: '新的依据' }, 'en')).toBe('新的依据')
  })

  it('并列的依据（匹配管线在候选依据后面追加的一条）：中文界面逐字相同，其余语言有叫法；是哪几只留在补充信息里不动', () => {
    // 让核心包真的拼一遍：同分的三只里规格不同的只有一只，补充信息只列它
    const item = tiedEvidence([
      { material: 'b', rank: 2, score: 98, code: 'AB00000000001', sameSpec: true },
      { material: 'c', rank: 3, score: 98, code: 'AB00000000002', sameSpec: false },
    ])
    expect(item).toEqual({ kind: 'tied', label: '并列', detail: 'AB00000000002' })
    expect(evidenceText(item, 'zh')).toBe('并列')
    for (const locale of locales.filter((one) => one !== 'zh')) {
      const text = evidenceText(item, locale)
      expect(text, `${locale}`).not.toContain('core.evidence.')
      expect(text.trim(), `${locale}`).not.toBe('')
      if (nonCjkLocales.includes(locale)) expect(text, `${locale}`).not.toMatch(CJK)
    }
    // 英文的叫法不与别的依据串种
    const others = built.map((sample) => evidenceText(sample.item as CandidateEvidence, 'en'))
    expect(others).not.toContain(evidenceText(item, 'en'))
    // 写法变了原样显示
    expect(evidenceText({ kind: 'tied', label: '并列 2 只' }, 'en')).toBe('并列 2 只')
  })
})

describe('置信分级与未匹配原因按界面语言取词', () => {
  it.each(Object.keys(CONFIDENCE_META) as ConfidenceLevel[])('置信分级 %s：中英与核心包逐字相同，六种语言都有叫法', (level) => {
    expect(confidenceText(level, 'zh')).toBe(CONFIDENCE_META[level].labelZh)
    expect(confidenceText(level, 'en')).toBe(CONFIDENCE_META[level].labelEn)
    for (const locale of locales) expect(confidenceText(level, locale), locale).not.toBe(`core.confidence.${level}`)
    for (const locale of nonCjkLocales) expect(confidenceText(level, locale), locale).not.toMatch(CJK)
  })

  it.each(UNMATCHED_REASONS)('未匹配原因 %s：叫法与提示的中英和核心包逐字相同', (reason) => {
    expect(unmatchedReasonText(reason, 'zh')).toBe(UNMATCHED_REASON_META[reason].labelZh)
    expect(unmatchedReasonText(reason, 'en')).toBe(UNMATCHED_REASON_META[reason].labelEn)
    expect(unmatchedHintText(reason, 'zh')).toBe(UNMATCHED_REASON_META[reason].hintZh)
    expect(unmatchedHintText(reason, 'en')).toBe(UNMATCHED_REASON_META[reason].hintEn)
  })

  it.each(UNMATCHED_REASONS)('未匹配原因 %s：其余语言不露出键名，不用汉字的语言里没有汉字', (reason) => {
    const code = reason as UnmatchedReason
    for (const locale of locales.filter((one) => one !== 'zh')) {
      const label = unmatchedReasonText(code, locale)
      const hint = unmatchedHintText(code, locale)
      expect(label, `${locale} label`).not.toContain('core.unmatched.')
      expect(hint, `${locale} hint`).not.toContain('core.unmatchedHint.')
      if (nonCjkLocales.includes(locale)) {
        expect(label, `${locale} label`).not.toMatch(CJK)
        expect(hint, `${locale} hint`).not.toMatch(CJK)
      }
    }
  })
})
