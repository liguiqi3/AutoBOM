import { describe, expect, it } from 'vitest'

import { dictionaries } from '@/i18n/dictionaries'
import { PERMISSIONS, permissionCatalog } from '@/lib/access/permissions'
import { labelText } from '@/lib/payload/labels'
import { LABEL_TRANSLATIONS } from '@/lib/payload/labelTranslations'

import { helpParts, type HelpBlock, type HelpPart } from './helpContent'
import { userGuideDe } from './userGuideDe'
import { userGuideEn } from './userGuideEn'
import { userGuideFr } from './userGuideFr'
import { userGuideJa } from './userGuideJa'
import { userGuideKo } from './userGuideKo'

// 帮助中心用户指南的守卫。中文版（helpContent）是源头，英文版的章节 id 与它一一对应；日、法、德、韩四种按英文版译出：
//   1. 章与节的 id 齐全、不重复，标题不为空；四种语言的 id 与英文版一致（目录锚点、从一种语言切到另一种语言时停在同一个位置）
//   2. 四种语言的块结构与英文版相同：每一节里块的类型与顺序、步骤与列表的条数、表格的行列数都一样，代码块逐字相同
//   3. 译文是那一种语言：法、德、韩的译文里不出现汉字（英文版同一格里有汉字的关键词除外——「电阻」这类是规则数据里原样存的中文）；
//      与英文整格相同的只可能是按键名、符号这类短格
// 中文版与英文版的块数本来就不一样（英文版补了一些句子），所以结构只拿英文版做基准

const HAN = /[\u3400-\u9fff]/
const TRANSLATED = { ja: userGuideJa, fr: userGuideFr, de: userGuideDe, ko: userGuideKo } as const
// 英文版里带引号、但不是界面叫法的短语：指南自己小节的标题、行文里的说法
const NOT_UI_LABELS = new Set([
  'Delivery packages, reports and scheduled reports',
  'Merge into …',
  'Notifications and reminders',
  'a match with little confidence',
  'copy into a draft → edit → publish',
  'how good are the rules',
  'issue with unpriced lines',
])

// 结构指纹：块的类型与顺序、条数、行列数
const shapeOf = (part: HelpPart): string[] => {
  const rows: string[] = []
  const blockShape = (block: HelpBlock): string[] => {
    switch (block.type) {
      case 'steps':
      case 'list':
        return [`items ${block.items.length}`]
      case 'table':
        return [`head ${block.head.length}`, ...block.rows.map((row) => `row ${row.length}`)]
      default:
        return []
    }
  }
  part.chapters.forEach((chapter) => {
    rows.push(`chapter ${chapter.id}`)
    chapter.sections.forEach((section) => {
      rows.push(`section ${section.id}`)
      section.blocks.forEach((block) => rows.push(`block ${block.type}`, ...blockShape(block)))
    })
  })
  return rows
}

// 除代码块以外的每一格文字，按阅读顺序
const textsOf = (part: HelpPart): string[] => {
  const out: string[] = [part.title, part.description]
  part.chapters.forEach((chapter) => {
    out.push(chapter.title)
    chapter.sections.forEach((section) => {
      out.push(section.title)
      section.blocks.forEach((block) => {
        if (block.type === 'para' || block.type === 'note') out.push(block.text)
        else if (block.type === 'steps' || block.type === 'list') out.push(...block.items)
        else if (block.type === 'table') out.push(...block.head, ...block.rows.flat())
      })
    })
  })
  return out
}

const codeBlocksOf = (part: HelpPart): string[] =>
  part.chapters.flatMap((chapter) => chapter.sections.flatMap((section) => section.blocks.flatMap((block) => (block.type === 'code' ? [block.text] : []))))

const idsOf = (part: HelpPart): string[] => [part.id, ...part.chapters.flatMap((chapter) => [chapter.id, ...chapter.sections.map((section) => section.id)])]

const englishTexts = textsOf(userGuideEn)

describe('帮助中心的用户指南', () => {
  it.each([
    ['zh', helpParts[0]],
    ['en', userGuideEn],
    ...Object.entries(TRANSLATED),
  ] as const)('%s：章与节的 id 齐全、不重复，标题不为空', (_locale, part) => {
    const ids = idsOf(part)
    expect(ids.every(Boolean), 'EMPTY_ID').toBe(true)
    expect(new Set(ids).size, 'DUPLICATE_ID').toBe(ids.length)
    expect(part.title.trim()).not.toBe('')
    expect(part.description.trim()).not.toBe('')
    for (const chapter of part.chapters) {
      expect(chapter.title.trim()).not.toBe('')
      expect(chapter.sections.length).toBeGreaterThan(0)
      for (const section of chapter.sections) {
        expect(section.title.trim(), `${chapter.id} / ${section.id}`).not.toBe('')
        expect(section.blocks.length, `${chapter.id} / ${section.id}`).toBeGreaterThan(0)
      }
    }
  })

  it('日、法、德、韩的章与节的 id 与英文版一致（中文版的 id 也与英文版一致）', () => {
    const english = idsOf(userGuideEn).sort()
    expect(english.length).toBeGreaterThan(30)
    for (const [locale, part] of Object.entries(TRANSLATED)) expect(idsOf(part).sort(), locale).toEqual(english)
    expect(idsOf(helpParts[0]).sort()).toEqual(english)
  })

  it.each(Object.entries(TRANSLATED))('%s：块的结构与英文版相同，代码块逐字相同', (_locale, part) => {
    const locale = _locale as keyof typeof TRANSLATED
    expect(shapeOf(part), locale).toEqual(shapeOf(userGuideEn))
    expect(codeBlocksOf(part), locale).toEqual(codeBlocksOf(userGuideEn))
    // 表格的行列数真的查到了东西（英文版有一百多行表格）
    expect(shapeOf(userGuideEn).filter((row) => row.startsWith('row ')).length, 'TABLE_ROWS_FOUND').toBeGreaterThan(100)
  })

  it.each(Object.entries(TRANSLATED))('%s：译文是那一种语言', (_locale, part) => {
    const locale = _locale as keyof typeof TRANSLATED
    const texts = textsOf(part)
    expect(texts.length, 'TEXT_CELLS').toBe(englishTexts.length)
    const unexpectedHan: string[] = []
    const untranslated: string[] = []
    texts.forEach((text, index) => {
      const english = englishTexts[index]
      // 与英文整格相同的，只可能是按键名、符号、模型名这类短格（“Odoo (mrp.bom)”），一句话都不行
      if (text === english && (english.match(/[A-Za-z]{3,}/g) ?? []).length >= 4) untranslated.push(`${index}: ${english.slice(0, 50)}`)
      // 日文里本来就有汉字，不查
      if (locale === 'ja') return
      if (HAN.test(text) && !HAN.test(english)) unexpectedHan.push(`${index}: ${text.slice(0, 50)}`)
    })
    expect(untranslated, 'SAME_AS_ENGLISH').toEqual([])
    expect(unexpectedHan, 'HAN_CHARACTERS').toEqual([])
  })

  // 英文版里点名了某个权限点的句子（“reviewers need “Review: four-eyes approval””这类），四种语言的译文点名的要是它在后台叫法表里的写法：
  // 角色表单里显示的就是那一个，别处另起一个说法就对不上。叫法互为子串的（“Rules: edit” 在 “Rules: edit versions” 里面）只认长的那一个
  it('点名权限点的句子，在日、法、德、韩里与后台叫法表是同一个写法', () => {
    const labels = PERMISSIONS.map((permission) => ({ permission, en: permissionCatalog[permission].label.en })).sort((a, b) => b.en.length - a.en.length)
    const namedPermissionOf = (text: string) =>
      labels.filter(({ en }) => text.includes(en)).find(({ en }) => !labels.some((other) => other.en !== en && other.en.includes(en) && text.includes(other.en)))
    const problems: string[] = []
    let named = 0
    englishTexts.forEach((english, index) => {
      const hit = namedPermissionOf(english)
      if (!hit) return
      named += 1
      for (const [locale, part] of Object.entries(TRANSLATED)) {
        const name = labelText(permissionCatalog[hit.permission].label, locale)
        const text = textsOf(part)[index]
        if (!text.includes(name)) problems.push(`${locale} 第 ${index} 格：英文点名「${hit.en}」，译文里没有「${name}」→ ${text.slice(0, 60)}`)
      }
    })
    expect(named, 'NAMED_PERMISSION_SENTENCES').toBeGreaterThan(5)
    expect(problems).toEqual([])
  })

  // 英文版里用引号点名的界面叫法（“Copy to new draft”、“Quote in batches”），必须是英文界面上真有的文字——工作台词典的英文、
  // 后台叫法表的英文。读者是拿着这个名字去界面上找的：以前这里写着 “Copy as draft”，而按钮上其实是 “Copy to new draft”。
  // 只差大小写的（run now / Run now）算对得上；菜单路径（Rules → Matching profiles）各段都在就行。
  // NOT_UI_LABELS 是行文里带引号、但不是界面叫法的短语
  it('英文版里引号点名的界面叫法都是英文界面上有的文字', () => {
    const corpus = Object.values(dictionaries.en).map((value) => value.replace(/\{[a-zA-Z0-9_]+\}/g, ''))
    const corpusLower = [...corpus, ...Object.keys(LABEL_TRANSLATIONS)].map((text) => text.toLowerCase())
    const found = (needle: string, list: string[]) => list.some((text) => text.includes(needle))
    const missing: string[] = []
    for (const text of englishTexts) {
      for (const match of text.matchAll(/"([^"\n]{2,90})"/g)) {
        const name = match[1]
      if (NOT_UI_LABELS.has(name)) continue
      // 去掉菜单路径末尾的箭头与括号里的补充说明。整个叫法本身就是一个括号时（界面上的「（清空）」）不剥：
      // 剥成了空串，空串在哪个词典里都找得到，这一条守护就成了空转
      const withoutArrow = name.replace(/\s*→\s*$/, '')
      const withoutNote = withoutArrow.replace(/\s*\([^)]*\)\s*$/, '').trim()
      const clean = withoutNote === '' ? withoutArrow.trim() : withoutNote
        const parts = clean.split(/\s*→\s*/).map((part) => part.trim())
        const ok = found(clean, corpus) || found(clean.toLowerCase(), corpusLower) || (parts.length > 1 && parts.every((part) => found(part.toLowerCase(), corpusLower)))
        if (!ok) missing.push(name)
      }
    }
    expect(missing, 'QUOTED_UI_NAMES').toEqual([])
  })
})
