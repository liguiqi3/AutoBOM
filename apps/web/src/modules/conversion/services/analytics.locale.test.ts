import { describe, expect, it } from 'vitest'

import { formatReportText, scheduledReportSubject, type AnalyticsReport } from './analytics'

// 定时报表的邮件与即时通讯摘要按报表配置上记的语言写。中文是源头的写法：换成从词典取词之后，发出去的文字必须与原来逐字相同
const report = {
  windowDays: 30,
  generatedAt: '2026-12-08T00:00:00.000Z',
  operations: { totalBoms: 12, completedBoms: 8, deliveredBoms: 5, totalRows: 340, averageMatchRatePct: 92.5 },
  quality: { confidenceBreakdown: { high: 100, medium: 60, low: 40 }, manualOverrideRatePct: 3.5, manualOverrideCount: 7, totalReviewedRows: 200 },
  reviewers: [{}, {}, {}],
} as unknown as AnalyticsReport

describe('定时报表的语言', () => {
  it('没有记语言的报表按中文写，文字与换成词典之前逐字相同', () => {
    for (const locale of [undefined, null, 'xx']) {
      expect(formatReportText('周报', report, locale)).toBe(
        [
          'AutoBOM 定时报表：周报（近 30 天）',
          '生成时间：2026-12-08T00:00:00.000Z',
          '',
          '[运营指标] BOM 总数 12（已完成 8 / 已交付 5），总行数 340，平均匹配率 92.5%',
          '[质量指标] 高/中/低置信 100/60/40，人工纠正率 3.5%（7/200）',
          '[人员指标] 活跃复核员 3 人，累计复核 200 行',
        ].join('\n'),
      )
      expect(scheduledReportSubject('周报', locale)).toBe('AutoBOM 定时报表：周报')
    }
  })

  // 数字都要带进去：某一种语言漏了占位符，邮件里就少一个数。
  // 运营与人员两行在英文、法文、德文里写成「叫法在前、数量在后」：一行里有好几个数量，不随数量变（见 dictionaryKeys.test.ts 的守护）
  it.each([
    ['en', 'AutoBOM scheduled report: Weekly (last 30 days)', '[Operations] BOMs in total: 12 (8 completed / 5 delivered), rows in total: 340, average match rate 92.5%'],
    ['ja', 'AutoBOM 定時レポート：Weekly（直近 30 日間）', '[運用指標] BOM 総数 12（完了 8 / 納品済み 5）、総行数 340、平均マッチング率 92.5%'],
    ['fr', 'Rapport programmé AutoBOM : Weekly (30 derniers jours)', "[Opérations] BOM au total : 12 (8 terminés / 5 livrés), lignes au total : 340, taux d'appariement moyen 92.5 %"],
    ['de', 'Geplanter AutoBOM-Bericht: Weekly (letzte 30 Tage)', '[Betrieb] BOMs insgesamt: 12 (8 abgeschlossen / 5 geliefert), Zeilen insgesamt: 340, durchschnittliche Zuordnungsquote 92.5%'],
    ['ko', 'AutoBOM 정기 보고서: Weekly(최근 30일)', '[운영 지표] BOM 총 12개(완료 8 / 납품 5), 총 340행, 평균 매칭률 92.5%'],
  ] as const)('%s：标题与三行指标用这种语言写，数字都在', (locale, heading, operations) => {
    const text = formatReportText('Weekly', report, locale)
    const lines = text.split('\n')
    expect(lines[0]).toBe(heading)
    expect(lines[1]).toContain('2026-12-08T00:00:00.000Z')
    expect(lines[3]).toBe(operations)
    // 质量那一行与人员那一行：各自的数字都要在这种语言的句子里
    const containsAll = (line: string, numbers: string[]) => numbers.forEach((number) => expect(line, `${locale} ${line}`).toContain(number))
    containsAll(lines[4], ['100', '60', '40', '3.5', '7', '200'])
    containsAll(lines[5], ['3', '200'])
    // 六种语言里没有哪一行留着中文的原文（日文里有汉字是正常的，不查日文）
    if (locale !== 'ja') expect(text).not.toMatch(/[\u3400-\u9fff]/)
    expect(scheduledReportSubject('Weekly', locale)).toContain('Weekly')
  })

  // 统计窗口最少是 1 天：标题在英文、法文、德文里要取单数词条（last 1 day），不能再写成 last 1 days。
  // 运营与人员两行改成叫法在前之后不随数量变
  it('数量都是 1 时：标题在英文、法文、德文里用单数，运营与人员两行照旧', () => {
    const single = {
      ...report,
      windowDays: 1,
      operations: { totalBoms: 1, completedBoms: 0, deliveredBoms: 0, totalRows: 1, averageMatchRatePct: 92.5 },
      reviewers: [{}],
    } as unknown as AnalyticsReport
    expect(formatReportText('Weekly', single, 'en').split('\n')).toEqual([
      'AutoBOM scheduled report: Weekly (last 1 day)',
      'Generated at: 2026-12-08T00:00:00.000Z',
      '',
      '[Operations] BOMs in total: 1 (0 completed / 0 delivered), rows in total: 1, average match rate 92.5%',
      '[Quality] High/medium/low confidence 100/60/40, manual correction rate 3.5% (7/200)',
      '[Reviewers] Active reviewers: 1, rows reviewed in total: 200',
    ])
    expect(formatReportText('Weekly', single, 'fr').split('\n')[0]).toBe('Rapport programmé AutoBOM : Weekly (1 dernier jour)')
    expect(formatReportText('Weekly', single, 'de').split('\n')[0]).toBe('Geplanter AutoBOM-Bericht: Weekly (letzter 1 Tag)')
    // 中文、日文、韩文的名词不随数量变
    expect(formatReportText('Weekly', single, 'zh').split('\n')[0]).toBe('AutoBOM 定时报表：Weekly（近 1 天）')
    expect(formatReportText('Weekly', single, 'ja').split('\n')[0]).toBe('AutoBOM 定時レポート：Weekly（直近 1 日間）')
    // 窗口不是 1 天时照旧取原词条
    expect(formatReportText('Weekly', report, 'en').split('\n')[0]).toBe('AutoBOM scheduled report: Weekly (last 30 days)')
  })
})
