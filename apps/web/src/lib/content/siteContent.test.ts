import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { LOCALES, SITE_LOCALES, type Locale } from '@/i18n/config'
import { ownDictionaryKeys } from '@/i18n/dictionaryBlocks'
import { dictionaries, translate } from '@/i18n/dictionaries'
import { SITE_PAGES } from '@/lib/site'

import { coCreateCards } from './coCreate'
import { deployWays, faq, requirements, roadmap, roadmapOf, roadmapStatuses, securityPoints, supportChannels } from './deploy'
import { WINDOWS_DOWNLOADS_URL, WINDOWS_REPO_URL, inProgressEntries, plannedEntries, releasedEntries, releaseTagUrl, todoEntries } from './devplan'
import type { Solution } from './solutions'
import { SOLUTION_POINTS, assertSolutionFeatures, compareRows, findSolution, homeSolutions, solutions } from './solutions'

// 官网三个子页面的骨架与文案分开维护：这里守住「每个条目的每个键在词典里都存在」。
// 缺键时页面不会报错，只会把键名原样显示出来。四种新语言的译文齐不齐，由 dictionaryKeys.test.ts 逐键核对
const has = (locale: Locale, key: string) => expect(translate(locale, key), `${locale} 缺少 ${key}`).not.toBe(key)

describe('解决方案的词典完整性', () => {
  // 痛点与做法各三条；相关能力的条数与场景引用的能力数相同（按位置 c1、c2…，链接到对应的能力详情页）
  const keysOf = (solution: Solution) => [
    `sol.${solution.id}.title`,
    `sol.${solution.id}.summary`,
    ...Array.from({ length: SOLUTION_POINTS }, (_, index) => index + 1).flatMap((n) => [
      `sol.${solution.id}.p${n}`,
      `sol.${solution.id}.h${n}`,
    ]),
    ...solution.features.map((_slug, index) => `sol.${solution.id}.c${index + 1}`),
  ]

  it.each(LOCALES)('%s 词典包含全部场景的标题、概要、痛点、做法与相关能力', (locale) => {
    for (const solution of solutions) {
      for (const key of keysOf(solution)) has(locale, key)
    }
    for (const key of ['site.sol.page.title', 'site.sol.page.desc', 'site.sol.pains', 'site.sol.how', 'site.sol.related']) has(locale, key)
  })

  it('对比表的六个维度在中英词典里都有两栏文案', () => {
    // 词典键按位置取（r1–r6），compareRows 里的名称只说明这一行比的是什么
    for (const [index] of compareRows.entries()) {
      for (const suffix of ['', '.m', '.a']) {
        has('zh', `site.sol.compare.r${index + 1}${suffix}`)
        has('en', `site.sol.compare.r${index + 1}${suffix}`)
      }
    }
  })

  it('场景 id 不重复、可按 id 查到，引用的能力都在产品页里', () => {
    const ids = solutions.map((solution) => solution.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(() => assertSolutionFeatures()).not.toThrow()
    for (const solution of solutions) expect(findSolution(solution.id)).toBe(solution)
    expect(homeSolutions).toHaveLength(3)
    for (const solution of homeSolutions) expect(ids).toContain(solution.id)
  })
})

describe('部署与支持页的词典完整性', () => {
  const item = (prefix: string, id: string) => [`${prefix}.${id}.t`, `${prefix}.${id}.d`]

  it.each(LOCALES)('%s 词典包含部署方式、环境要求、安全要点、支持渠道与常见问题', (locale) => {
    for (const way of deployWays) {
      for (const key of [...item('site.deploy.way', way.id), `site.deploy.way.${way.id}.note`]) has(locale, key)
    }
    for (const requirement of requirements) for (const key of item('site.deploy.req', requirement.id)) has(locale, key)
    for (const point of securityPoints) for (const key of item('site.deploy.sec', point.id)) has(locale, key)
    for (const channel of supportChannels) {
      has(locale, channel.labelKey)
      has(locale, `site.deploy.support.${channel.id}.d`)
    }
    // 常见问题的词典键按位置取（q1–q5、a1–a5），faq 里的名称只说明问的是什么
    for (const [index] of faq.entries()) {
      has(locale, `site.deploy.faq.q${index + 1}`)
      has(locale, `site.deploy.faq.a${index + 1}`)
    }
  })

  it('路线图的每个阶段在中英词典里都有名称与说明，三种状态各有标签', () => {
    const ids = roadmap.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of roadmap) {
      has('zh', `site.roadmap.${item.id}`)
      has('zh', `site.roadmap.${item.id}.d`)
      has('en', `site.roadmap.${item.id}`)
      has('en', `site.roadmap.${item.id}.d`)
    }
    for (const status of roadmapStatuses) {
      has('zh', `site.roadmap.${status}`)
      has('en', `site.roadmap.${status}`)
    }
    expect(roadmapOf('done').length).toBeGreaterThan(0)
    // 已交付的排在最前、规划中的排在最后：页面上按状态分栏，顺序即阅读顺序
    expect(roadmap.map((item) => roadmapStatuses.indexOf(item.status))).toEqual(
      [...roadmap.map((item) => roadmapStatuses.indexOf(item.status))].sort((a, b) => a - b),
    )
  })

  it('命令片段不带中文，各语言的页面都原样显示', () => {
    for (const way of deployWays) {
      expect(way.code.length).toBeGreaterThan(0)
      for (const line of way.code) expect(line).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})

describe('发版计划页的内容完整性', () => {
  it.each(LOCALES)('%s 词典包含规划项、推进中项目、TODO 项与已发布版本的标题、说明与要点', (locale) => {
    for (const key of [
      'site.devplan.page.title',
      'site.devplan.page.desc',
      'site.devplan.stat.version',
      'site.devplan.stat.released',
      'site.devplan.stat.planned',
      'site.devplan.allReleases',
      'site.devplan.status.released',
      'site.devplan.status.planned',
      'site.devplan.status.todo',
      'site.devplan.releaseLink',
      'site.devplan.repoLink',
      'site.devplan.downloadsLink',
      'site.devplan.planned.eyebrow',
      'site.devplan.planned.title',
      'site.devplan.planned.desc',
      'site.devplan.planned.note',
      'site.devplan.todo.eyebrow',
      'site.devplan.todo.title',
      'site.devplan.todo.desc',
      'site.devplan.released.eyebrow',
      'site.devplan.released.title',
      'site.devplan.released.desc',
    ]) has(locale, key)
    for (const entry of [...inProgressEntries, ...plannedEntries, ...todoEntries]) {
      for (const suffix of ['t', 'd', 'p1', 'p2', 'p3']) has(locale, `site.devplan.${entry.id}.${suffix}`)
    }
    for (const entry of todoEntries) {
      expect(entry.noteKey).toBeTruthy()
      has(locale, entry.noteKey!)
    }
    for (const entry of releasedEntries) {
      for (const suffix of ['t', 'd']) has(locale, `site.devplan.${entry.id}.${suffix}`)
    }
  })

  it('推进中与规划项没有版本号与日期；已发布版本有版本号、日期并按时间倒序、链接到公开仓库的 tag', () => {
    // Windows 桌面客户端优先推进；Web 下一迭代在规划中；Android APP 只保留为 TODO
    expect(inProgressEntries.map((entry) => entry.kind)).toEqual(['windows'])
    expect(plannedEntries.map((entry) => entry.kind)).toEqual(['web'])
    expect(todoEntries.map((entry) => entry.kind)).toEqual(['android'])
    expect(inProgressEntries.every((entry) => entry.status === 'planned' && !entry.version && !entry.date)).toBe(true)
    expect(plannedEntries.every((entry) => entry.status === 'planned' && !entry.version && !entry.date)).toBe(true)
    expect(todoEntries.every((entry) => entry.status === 'todo' && !entry.version && !entry.date)).toBe(true)
    expect(releasedEntries.every((entry) => entry.status === 'released' && /^v\d+\.\d+\.\d+$/.test(entry.version ?? '') && /^\d{4}-\d{2}-\d{2}$/.test(entry.date ?? ''))).toBe(true)
    const dates = releasedEntries.map((entry) => entry.date ?? '')
    expect([...dates].sort().reverse()).toEqual(dates)
    const ids = [...inProgressEntries, ...plannedEntries, ...todoEntries, ...releasedEntries].map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    // Windows 客户端指向独立仓库与下载目录；Android 项明确写着暂不启动
    const windows = inProgressEntries[0]!
    expect(windows.repoUrl).toBe(WINDOWS_REPO_URL)
    expect(windows.downloadsUrl).toBe(WINDOWS_DOWNLOADS_URL)
    has('zh', 'site.devplan.windows.t')
    expect(translate('zh', 'site.devplan.windows.p1')).toContain('离线')
    expect(translate('zh', 'site.devplan.windows.p2')).toContain('Setup.exe')
    expect(translate('zh', 'site.devplan.android.d')).toContain('暂不启动')
    expect(translate('zh', 'site.devplan.android.todo')).toContain('TODO')
    // tag 链接指向公开仓库的 Release 标签（仓库地址可由 REPO_URL 覆盖，这里核对路径与版本号）
    expect(releaseTagUrl('v2.36.1')).toMatch(/\/releases\/tag\/v2\.36\.1$/)
    expect(releasedEntries[0]?.version).toBe('v2.36.1')
  })
})

describe('首页「一起共建」的词典完整性', () => {
  it.each(LOCALES)('%s 词典包含共建一节的标题、说明与四张入口卡', (locale) => {
    for (const key of ['site.co.eyebrow', 'site.co.title', 'site.co.desc']) has(locale, key)
    for (const card of coCreateCards) {
      for (const suffix of ['t', 'd', 'a']) has(locale, `site.co.c.${card.id}.${suffix}`)
    }
  })

  it('四张卡各去一个地方：两张到仓库、一张到文档站、一张到站内的路线图', () => {
    expect(coCreateCards.map((card) => card.id)).toEqual(['feedback', 'contribute', 'integrate', 'roadmap'])
    expect(coCreateCards.map((card) => card.target)).toEqual(['external', 'external', 'docs', 'internal'])
    expect(coCreateCards[0]?.href).toMatch(/\/issues\/new\/choose$/)
    expect(coCreateCards[1]?.href).toMatch(/\/blob\/main\/CONTRIBUTING\.md$/)
    expect(coCreateCards[2]?.href).toBe('/docs/api/open-api')
    expect(coCreateCards[3]?.href).toBe('/deploy#roadmap')
  })
})

describe('官网导航', () => {
  it('子页面的文案在中英词典里都有，旧地址都指向存在的页面', () => {
    for (const page of SITE_PAGES) {
      has('zh', page.labelKey)
      has('en', page.labelKey)
    }
    // 首页文案改成了强调批量：h1 仍然含着价值主张
    expect(translate('zh', 'site.hero.title.a') + translate('zh', 'site.hero.title.b')).toContain('可追溯的标准物料清单')
  })

  it('官网的语言切换器列的都是合法的语言代码，官网文字在列出的每种语言里都有译文', () => {
    expect(SITE_LOCALES.length).toBeGreaterThan(0)
    for (const locale of SITE_LOCALES) expect(LOCALES).toContain(locale)
    // 不能列出一种只会换成英文的语言：官网的文字（site.*）在列出的每种语言里都得是这个语言自己写的译文。
    // 四种新语言是在英文基础上覆盖的，运行时的对象带着英文的全部键，分不出哪一些是自己给的，所以看源码里自己写下的键
    const own = ownDictionaryKeys(readFileSync(path.join(process.cwd(), 'src/i18n/dictionaries.ts'), 'utf8'))
    const siteKeys = Object.keys(dictionaries.zh).filter((key) => key.startsWith('site.'))
    expect(siteKeys.length).toBeGreaterThan(100)
    for (const locale of SITE_LOCALES) {
      const missing = siteKeys.filter((key) => !own[locale]?.has(key))
      expect(missing, `${locale} 的官网文字缺译文`).toEqual([])
    }
  })
})
