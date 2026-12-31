import { describe, expect, it } from 'vitest'

import { qualityBreakdownCsv, qualityBreakdownLabels, qualityExportLabels, qualityTrendCsv, replenishmentCsv } from './qualityExport'
import type { DailyQualityTrendPoint, ReplenishmentSuggestion } from './analytics'

const point = (overrides: Partial<DailyQualityTrendPoint> = {}): DailyQualityTrendPoint => ({
  date: '2026-12-30',
  boms: 3,
  rows: 120,
  matchedRows: 100,
  needsReviewRows: 20,
  manualOverrideCount: 4,
  matchRatePct: 83.3,
  ...overrides,
})

const suggestion = (overrides: Partial<ReplenishmentSuggestion> = {}): ReplenishmentSuggestion => ({
  signature: 'IC-UNKNOWN-001',
  sampleDescription: 'MCU 32-bit',
  samplePackage: 'LQFP-48',
  occurrences: 7,
  bomCount: 2,
  reason: 'no_pn_in_library',
  lastSeenAt: '2026-12-30T08:00:00.000Z',
  ...overrides,
})

describe('匹配质量趋势与补料建议导出（v2.40.0）', () => {
  it('质量趋势 CSV：表头按语言取，一天一行，带 BOM 头与 CRLF', () => {
    const csv = qualityTrendCsv([point(), point({ date: '2026-12-31', matchRatePct: 90 })], qualityExportLabels('zh'))
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('日期 (UTC),BOM 数,总行数,已匹配/确认行,待复核行,人工改判,匹配率')
    expect(lines[1]).toBe('2026-12-30,3,120,100,20,4,83.3')
    expect(lines[2]).toBe('2026-12-31,3,120,100,20,4,90')
  })

  it('英文表头走英文词典', () => {
    const csv = qualityTrendCsv([point()], qualityExportLabels('en'))
    expect(csv).toContain('Date (UTC),BOMs,Rows,Matched / confirmed rows,Needs review,Manual overrides,Match rate')
  })

  it('补料建议 CSV：缺原因与最近出现时留空；以 = + - @ 开头的文本前补单引号防公式注入', () => {
    const csv = replenishmentCsv(
      [
        suggestion({ signature: '=SUM(A1)', reason: null, lastSeenAt: null }),
        suggestion({ signature: 'RC0603', sampleDescription: '电阻, 10k', occurrences: 1 }),
      ],
      qualityExportLabels('zh'),
    )
    const lines = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n')
    expect(lines[0]).toBe('料号 / 特征,示例描述,示例封装,出现次数,涉及 BOM,原因,最近出现')
    expect(lines[1]).toBe("'=SUM(A1),MCU 32-bit,LQFP-48,7,2,,")
    expect(lines[2]).toBe('RC0603,"电阻, 10k",LQFP-48,1,2,no_pn_in_library,2026-12-30T08:00:00.000Z')
  })

  it('按客户 / 按规则版本拆分的 CSV（v2.41）：名称、BOM 数、行数、已匹配行、匹配率', () => {
    const csv = qualityBreakdownCsv(
      [
        { key: 'c1', name: '示例客户', boms: 2, rows: 10, matchedRows: 8, matchRatePct: 80 },
        { key: 'c2', name: '=EVIL', boms: 1, rows: 2, matchedRows: 1, matchRatePct: 50 },
      ],
      qualityBreakdownLabels('zh'),
    )
    const lines = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n')
    expect(lines[0]).toBe('名称,BOM 数,总行数,已匹配/确认行,匹配率')
    expect(lines[1]).toBe('示例客户,2,10,8,80')
    expect(lines[2]).toBe("'=EVIL,1,2,1,50")
  })
})
