import { describe, expect, it } from 'vitest'

import type { Locale } from './config'
import { countText, dictionaries, PLURAL_LOCALES } from './dictionaries'

describe('带数量的词条（countText）', () => {
  it('有单复数的语言：数量为 1 取单数词条，其余数量取原词条', () => {
    expect(countText('en', 'rw.topCandidate', 1)).toBe('1 candidate')
    expect(countText('en', 'rw.topCandidate', 2)).toBe('2 candidates')
    expect(countText('en', 'rw.topCandidate', 0)).toBe('0 candidates')
    expect(countText('fr', 'rw.topCandidate', 1)).toBe('1 candidat')
    expect(countText('de', 'rw.topCandidate', 1)).toBe('1 Kandidat')
    // 确认框、批量操作条这一类整句同理
    expect(countText('en', 'rw.undoBar', 1, { action: 'Reject' })).toBe('"Reject" was applied to 1 row')
    expect(countText('en', 'rw.undoBar', 3, { action: 'Reject' })).toBe('"Reject" was applied to 3 rows')
  })

  it('没有单复数的语言：数量为 1 也用本语言的原词条，不会取到英文的单数词条', () => {
    // 日文、韩文以英文为底表，对象上带着英文的 .one；countText 只在有单复数的语言里去找它
    const noPlural: Locale[] = ['zh', 'ja', 'ko']
    for (const locale of noPlural) {
      expect(PLURAL_LOCALES).not.toContain(locale)
      expect(countText(locale, 'rw.topCandidate', 1)).toBe(dictionaries[locale]['rw.topCandidate'].replace('{n}', '1'))
      expect(countText(locale, 'rw.topCandidate', 1)).not.toContain('{')
    }
    expect(countText('zh', 'rw.topCandidate', 1)).toBe('1 个候选')
    expect(countText('ja', 'rw.topCandidate', 1)).toBe('候補 1 件')
  })

  it('原词条里没有数量占位符的只回名词本身', () => {
    expect(countText('en', 'common.records', 1)).toBe('record')
    expect(countText('en', 'common.records', 12)).toBe('records')
    expect(countText('zh', 'common.records', 1)).toBe('条记录')
  })

  // 清单第 148 节补的一批：合并与沿用、真值表核对、物料治理、通知正文、回滚的拒绝原因
  it('合并与沿用、真值表核对、物料治理、通知、回滚：数量为 1 取单数', () => {
    expect(countText('en', 'merge.done', 1)).toBe('Merged successfully: created new BOM with 1 row.')
    expect(countText('en', 'merge.done', 12)).toBe('Merged successfully: created new BOM with 12 rows.')
    expect(countText('fr', 'cmp.carry.btn', 1)).toBe('Reporter les décisions inchangées (1 ligne)')
    expect(countText('fr', 'cmp.carry.btn', 4)).toBe('Reporter les décisions inchangées (4 lignes)')
    expect(countText('de', 'cmp.carry.confirm', 1)).toContain('auf 1 offene Zeile der Ziel-BOM übernehmen?')
    expect(countText('en', 'rpt.truth.note.uncheckable', 1)).toContain('For 1 other row the matching truth record')
    // 单数那一句里不再出现数量本身（只核对了最近的一份 BOM）
    expect(countText('en', 'rpt.truth.note.limit', 1, { maxBoms: 100, maxRows: 20000 })).toBe(
      'Only the latest BOM was checked (at most 100 BOMs and 20000 rows at a time); earlier ones were not checked.',
    )
    expect(countText('en', 'rpt.truth.note.limit', 3, { maxBoms: 100, maxRows: 20000 })).toContain('Only the latest 3 BOMs were checked')
    expect(countText('en', 'gov.clusterCount', 1)).toBe('(1 active material; it is the primary by default)')
    expect(countText('en', 'qd.issue.blockedOpen', 1)).toBe('1 line has no matched material yet: finish the review and reprice before issuing.')
    expect(countText('de', 'notif.kind.review_overdue.body', 1, { label: 'BOM-A', customer: 'Aurora', time: '01.12.2026' })).toBe(
      'BOM-A (Aurora) war am 01.12.2026 fällig; 1 Zeile ist noch offen.',
    )
    expect(countText('fr', 'job.rollback.block.hasQuotations', 1)).toContain('comporte déjà 1 devis')
    // 导入任务详情页按回滚原因拼键取的那两句（dictionaryKeys.test.ts 里登记在 COUNT_KEY_ROUTES）：数量是 1 时同样是单数
    expect(countText('en', 'job.rollback.block.hasComments', 1)).toBe(
      'The rows of the BOM created by this import already have 1 comment and cannot be rolled back: a rollback deletes this BOM together with its rows.',
    )
    expect(countText('en', 'job.rollback.block.hasComments', 2)).toContain('already have 2 comments')
    expect(countText('de', 'job.rollback.block.hasQuotations', 1)).toContain('bereits 1 Angebot')
    expect(countText('de', 'job.rollback.block.hasQuotations', 3)).toContain('bereits 3 Angebote')
    expect(countText('en', 'feat.overview.count', 1)).toBe('1 item')
  })

  it('其余占位符换成给的值，没给的留着不动；换进去的内容不会再被当成占位符替换一遍', () => {
    expect(countText('en', 'et.previewSheetRows', 1, { name: 'BOM' })).toBe('BOM (1 row)')
    // 工作表名里带着文件名变量这样的花括号：只替换一次，{name} 里换进来的 {n} 原样保留
    expect(countText('en', 'et.previewSheetRows', 2, { name: 'Sheet {n}' })).toBe('Sheet {n} (2 rows)')
    expect(countText('en', 'mp.trial.summary', 1, { changed: 0, lost: 1, gained: 0, baseline: 1, trial: 1 })).toBe(
      'First row: 0 with changed candidates, 1 that lost their candidates, 0 that gained candidates; matched rows 1 → 1',
    )
    expect(countText('en', 'mp.trial.summary', 50, { changed: 2, lost: 1, gained: 0, baseline: 40, trial: 41 })).toBe(
      'First 50 rows: 2 with changed candidates, 1 that lost their candidates, 0 that gained candidates; matched rows 40 → 41',
    )
    // 没给的占位符留着不动：调用处漏传时界面上看得出是哪一个
    expect(countText('en', 'rw.batchTitle', 1)).toBe('{action} on 1 row?')
    expect(countText('en', 'rw.batchTitle', 2, { action: 'Reject' })).toBe('Reject on 2 rows?')
  })

  it('每一种有单复数的语言里，每个 .one 词条都能把占位符换干净，并且与原词条的占位符一致', () => {
    const oneKeys = Object.keys(dictionaries.en)
      .filter((key) => key.endsWith('.one'))
      .sort()
    expect(oneKeys.length).toBeGreaterThanOrEqual(20)
    const placeholdersOf = (value: string) => [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort()
    const problems: string[] = []
    for (const locale of PLURAL_LOCALES) {
      for (const key of oneKeys) {
        const base = key.slice(0, -4)
        const single = dictionaries[locale][key]
        const plural = dictionaries[locale][base]
        if (single === undefined || plural === undefined) {
          problems.push(`${locale} ${key} 缺词条`)
          continue
        }
        // 占位符与原词条一致，只允许少一个数量 {n}
        const singleNames = placeholdersOf(single)
        const pluralNames = placeholdersOf(plural)
        if (singleNames.some((name) => !pluralNames.includes(name)) || pluralNames.some((name) => !singleNames.includes(name) && name !== 'n')) {
          problems.push(`${locale} ${key} 占位符不一致`)
        }
        const vars: Record<string, string | number> = {}
        for (const name of placeholdersOf(single)) vars[name] = 'X'
        const text = countText(locale, base, 1, vars)
        if (text.includes('{') || text !== single.replace(/\{([a-zA-Z0-9_]+)\}/g, (raw, name: string) => (name === 'n' ? '1' : 'X'))) {
          problems.push(`${locale} ${key} 取词结果不对：${text}`)
        }
      }
    }
    expect(problems).toEqual([])
  })
})
