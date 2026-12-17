import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import { dictionaries, PLURAL_LOCALES } from './dictionaries'
import { ownDictionaryKeys } from './dictionaryBlocks'

// 词典的完整性守卫。界面上取词时查不到键不会报错，只会把键名原样显示出来（例如按钮上写着「common.cancel」），
// 页面走查时很容易漏掉。这里查这几件事：
//   1. 中文与英文的键完全一致——其余四种语言在英文的基础上覆盖，缺了键会悄悄退回英文，中文与英文则各管各的；
//       单复数用的 .one 词条例外，只放在有单复数的语言里（见下面单独的一条）
//   2. 源码里以字面量调用的 t('键')、translate(locale, '键') 都在词典里。动态拼出来的键（t(`status.${value}`)）查不到，不在此列
//   3. 没有空文案
//   4. 同一种语言里没有重复定义的键——运行时后一条覆盖前一条、不报错，改了前一条的文案却怎么都不生效
//   5. 同一个键在六种语言里的占位符一致——某种语言漏了 {n}，取词时替换不到，界面上露出花括号
//   6. 带数量的词条：countText 取的词条都有 .one；.one 只放在有单复数的语言里，原词条齐全，占位符与原词条一致；
//       有 .one 的键每一处取词都经 countText 或者把数量放进了 n（取出来再自己填 {n} 的取不到单数词条）
//   7. 英文、法文、德文、韩文的取值里没有汉字——端到端的英文走查只看它走过的页面，这里把整份词典查一遍
// 按取值拼出来的键（t(`status.${value}`)）不在这里查：拼键用的取值来自各处定义它们的常量，在 enumKeys.test.ts 里逐类核对

const SOURCE_ROOT = path.resolve(process.cwd(), 'src')
const DICTIONARY_FILE = path.join(SOURCE_ROOT, 'i18n/dictionaries.ts')

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/dictionaries\.ts$|\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

// t('键') 与 translate(locale, '键')；第二个参数是语言。countText(locale, '键', n) 只收原词条，.one 由它自己去找
const keyPatterns = [
  /\bt\(\s*'([a-zA-Z0-9_.]+)'\s*[,)]/g,
  /\btranslate\(\s*[a-zA-Z_]+\s*,\s*'([a-zA-Z0-9_.]+)'\s*[,)]/g,
]
const countKeyPattern = /\bcountText\(\s*[a-zA-Z_]+\s*,\s*'([a-zA-Z0-9_.]+)'/g

const placeholdersOf = (value: string) => [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort().join(',')

// 导出的代码里用 say('x') 取词，x 是不是完整的键取决于这一段代码里 say 的定义：
// 汇总表的 say 补 exp.sum. 前缀、示例数据的 say 补 et.sample. 前缀、候选依据的 say 补 core.evidence. 前缀，
// 交付包与报价单的 say 就是 translatorFor（键是完整的）。按定义把源文件分段，每段里的调用各自补上那一段的前缀
// （前缀可能写在定义的第二行，所以把定义后面两行一起看）
const sayKeysOf = (source: string): string[] =>
  source.split(/\r?\n(?=[ \t]*const say\b)/).flatMap((part) => {
    const definition = /^[ \t]*const say\b[^\n]*(?:\r?\n[^\n]*){0,2}/m.exec(part)?.[0] ?? ''
    const prefix = /`([a-z.]+)\$\{key}`/.exec(definition)?.[1] ?? ''
    return [...part.slice(definition.length).matchAll(/\bsay\('([a-zA-Z0-9_.-]+)'/g)].map((match) => `${prefix}${match[1]}`)
  })

// 用语法树找出同一种语言里重复定义的键：const xx: Dictionary = { … } 这个对象字面量里出现两次的属性名
const duplicateKeys = (source: string): string[] => {
  const file = ts.createSourceFile('dictionaries.ts', source, ts.ScriptTarget.Latest, true)
  const duplicates: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      const seen = new Set<string>()
      for (const property of node.initializer.properties) {
        if (!ts.isPropertyAssignment(property)) continue
        const name = property.name.getText(file).replace(/^['"]|['"]$/g, '')
        if (seen.has(name)) {
          const line = file.getLineAndCharacterOfPosition(property.getStart(file)).line + 1
          duplicates.push(`${node.name.getText(file)}: ${name}（第 ${line} 行）`)
        }
        seen.add(name)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return duplicates
}

describe('界面词典的完整性', () => {
  it('中文与英文的键完全一致（单复数的 .one 除外）', () => {
    const en = Object.keys(dictionaries.en).sort()
    expect(en.filter((key) => !key.endsWith('.one') && !dictionaries.zh[key])).toEqual([])
    expect(Object.keys(dictionaries.zh).filter((key) => !dictionaries.en[key])).toEqual([])
  })

  it('源码里以字面量调用的 t(键)、translate(locale, 键) 都在词典里', () => {
    const used = new Map<string, string>()
    for (const file of walk(SOURCE_ROOT)) {
      const source = readFileSync(file, 'utf8')
      for (const pattern of keyPatterns) {
        for (const match of source.matchAll(pattern)) {
          const key = match[1]
          if (!used.has(key)) used.set(key, path.relative(SOURCE_ROOT, file).split(path.sep).join('/'))
        }
      }
    }
    const missing = [...used.keys()].filter((key) => !dictionaries.zh[key]).sort()
    expect(missing.map((key) => `${key}  (${used.get(key)})`)).toEqual([])
  })

  it('没有空文案', () => {
    const empty = (locale: keyof typeof dictionaries) =>
      Object.entries(dictionaries[locale])
        .filter(([, value]) => typeof value !== 'string' || value.trim() === '')
        .map(([key]) => key)
    for (const locale of Object.keys(dictionaries) as (keyof typeof dictionaries)[]) expect(empty(locale), locale).toEqual([])
  })

  it('同一种语言里没有重复定义的键', () => {
    expect(duplicateKeys(readFileSync(DICTIONARY_FILE, 'utf8'))).toEqual([])
  })

  it('同一个键在六种语言里的占位符一致', () => {
    // 中文写的是 {n}、某一种语言漏了或写成了 {count}，取词时 replace('{n}') 就替换不到，界面上露出花括号
    const mismatch: string[] = []
    for (const [key, zh] of Object.entries(dictionaries.zh)) {
      for (const locale of ['en', 'ja', 'fr', 'de', 'ko'] as const) {
        const value = dictionaries[locale][key]
        if (value !== undefined && placeholdersOf(value) !== placeholdersOf(zh)) mismatch.push(`${locale} ${key}: {${placeholdersOf(zh)}} vs {${placeholdersOf(value)}}`)
      }
    }
    expect(mismatch).toEqual([])
  })

  it('源码里以字面量调用 countText 的词条都有单数词条', () => {
    // 数量为 1 时 countText 取「键.one」。英文里没有这一条就一律显示复数（1 rows），所以用了 countText 就得给 .one；
    // 名词不随数量变的句子（All (3)）不需要它，直接用 t()
    const used = new Map<string, string>()
    for (const file of walk(SOURCE_ROOT)) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(countKeyPattern)) {
        if (!used.has(match[1])) used.set(match[1], path.relative(SOURCE_ROOT, file).split(path.sep).join('/'))
      }
    }
    expect(used.size, '源码里应当有 countText 的字面量调用').toBeGreaterThan(0)
    const missing = [...used.keys()].filter((key) => !dictionaries.en[`${key}.one`] || !dictionaries.zh[key]).sort()
    expect(missing.map((key) => `${key}  (${used.get(key)})`)).toEqual([])
  })

  // 有单数词条的键按字面量出现在源码里时，取词要么经 countText，要么把数量放进参数 n（取词函数与 countText 是同一条规则）。
  // 用 t、translate 取出来再自己填 {n} 的取不到单数词条，数量是 1 时仍显示复数（导入任务详情页的回滚原因曾经就是这样）。
  // 按变量或模板字符串拼键的几处查不到键，连同只是把键交给别的函数去取的那两处，登记在 COUNT_KEY_ROUTES 里：
  // 每一处登记它所在的文件，以及那一处经什么取到 countText（via 要在那份源码里找得到）。
  // 登记的键在源码里有了字面量的调用时这里会报出来，那时把这一行删掉
  const countKeyRoutes = {
    rollbackReason: {
      file: 'components/admin/ImportJobDetail.tsx',
      via: /countText\(locale, `job\.rollback\.block\.\$\{rollback\.blockedReason\}/,
    },
    notificationBody: {
      file: 'modules/notify/services/describe.ts',
      via: /const fillBody = \(key: string\) => \(translate\(locale, key\)\.includes\('\{n\}'\) \? countText\(locale, key, values\.open, values\)/,
    },
  }
  const COUNT_KEY_ROUTES: Record<string, keyof typeof countKeyRoutes> = {
    'job.rollback.block.hasComments': 'rollbackReason',
    'job.rollback.block.hasQuotations': 'rollbackReason',
    'job.rollback.block.hasSubBomReferences': 'rollbackReason',
    'notif.kind.bom_ready_for_review.body': 'notificationBody',
    'notif.kind.review_due_soon.body': 'notificationBody',
    'notif.kind.review_overdue.body': 'notificationBody',
    'notif.kind.review_overdue.bodyAgain': 'notificationBody',
    'notif.kind.review_overdue.bodyUnclaimed': 'notificationBody',
  }
  it('有单数词条的键，每一处取词都经 countText，或者把数量放进了 n', () => {
    const oneKeys = Object.keys(dictionaries.en)
      .filter((key) => key.endsWith('.one'))
      .map((key) => key.slice(0, -4))
    const quoted = new RegExp(`(['"\`])(${oneKeys.map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\1`, 'g')
    // 这次调用剩下的参数：走到与键同一层的右括号为止（中间的逗号、括号、模板字符串都照常走过）
    const restOfCall = (text: string): string => {
      let depth = 0
      for (let index = 0; index < text.length; index += 1) {
        const char = text[index]
        if (char === '(' || char === '[' || char === '{') depth += 1
        else if (char === ')' && depth === 0) return text.slice(0, index)
        else if (char === ')' || char === ']' || char === '}') depth -= 1
      }
      return text.slice(0, 200)
    }
    const problems: string[] = []
    const called = new Set<string>()
    const seen = new Set<string>()
    let routed = 0
    for (const file of walk(SOURCE_ROOT)) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(quoted)) {
        const key = match[2]
        seen.add(key)
        const at = match.index ?? 0
        const where = `${path.relative(SOURCE_ROOT, file).split(path.sep).join('/')}:${source.slice(0, at).split('\n').length}`
        const before = source.slice(Math.max(0, at - 240), at)
        const asArgument = /[(,]\s*$/.test(before)
        if (!asArgument) {
          if (!(key in COUNT_KEY_ROUTES)) problems.push(`${where}  ${key} 只是引用了键：没经 countText，也没登记`)
          continue
        }
        called.add(key)
        const lastCount = before.lastIndexOf('countText(')
        if (lastCount !== -1 && !before.slice(lastCount).includes(')')) {
          routed += 1
          continue
        }
        if (/(^|[^a-zA-Z0-9_$.])n\s*[:,}]/.test(restOfCall(source.slice(at + match[0].length)))) {
          routed += 1
          continue
        }
        problems.push(`${where}  ${key} 取出来以后自己填了数量，单数词条取不到`)
      }
    }
    for (const [key, routeName] of Object.entries(COUNT_KEY_ROUTES)) {
      if (!dictionaries.en[`${key}.one`]) problems.push(`登记的 ${key} 没有单数词条`)
      else if (called.has(key)) problems.push(`登记的 ${key} 在源码里有了字面量的调用，从 COUNT_KEY_ROUTES 里删掉`)
      const route = countKeyRoutes[routeName]
      if (!route.via.test(readFileSync(path.join(SOURCE_ROOT, route.file), 'utf8'))) problems.push(`${route.file} 里找不到 ${key} 经 countText 取的那一处，登记的 via 要跟着改`)
    }
    expect(problems, 'COUNT_KEY_ROUTES').toEqual([])
    // 守护自己不空转：按字面量取的、登记的都还有一批
    expect(routed).toBeGreaterThan(40)
    expect(seen.size).toBeGreaterThan(40)
    expect(Object.keys(COUNT_KEY_ROUTES).length).toBeGreaterThan(3)
  })

  it('单数词条只放在有单复数的语言里，原词条齐全，占位符与原词条一致', () => {
    const own = ownDictionaryKeys(readFileSync(DICTIONARY_FILE, 'utf8'))
    const oneKeys = [...own.en].filter((key) => key.endsWith('.one')).sort()
    expect(oneKeys.length).toBeGreaterThan(0)
    const problems: string[] = []
    for (const key of oneKeys) {
      const base = key.slice(0, -4)
      for (const locale of PLURAL_LOCALES) {
        // 覆盖层并入了英文的 .one：法文、德文自己没写时会原样显示英文的单数
        if (!own[locale].has(key)) problems.push(`${locale} 没有自己的 ${key}`)
        const single = dictionaries[locale][key]
        const plural = dictionaries[locale][base]
        if (single === undefined || plural === undefined) {
          problems.push(`${locale} ${key} 缺词条`)
          continue
        }
        // 占位符与原词条一致；只允许少一个数量 {n}（First row: 比 First 1 row: 顺）
        const singleNames = placeholdersOf(single).split(',').filter(Boolean)
        const pluralNames = placeholdersOf(plural).split(',').filter(Boolean)
        const extra = singleNames.filter((name) => !pluralNames.includes(name))
        const dropped = pluralNames.filter((name) => !singleNames.includes(name) && name !== 'n')
        if (extra.length || dropped.length) problems.push(`${locale} ${key} 的占位符与原词条不一致（多出 ${extra.join(',')}，少了 ${dropped.join(',')}）`)
      }
      // 中文、日文、韩文没有单复数：countText 不去找 .one，写了也不会被用到
      for (const locale of ['zh', 'ja', 'ko']) if (own[locale].has(key)) problems.push(`${locale} 不该有 ${key}`)
    }
    expect(problems).toEqual([])
  })

  // 六种语言真正接全：日、法、德、韩每一条都要有自己写的译文。以前缺的键悄悄退回英文，切到日语的界面上中英夹杂；
  // 新加键时四种语言一起加（整段生成词典的脚本会按已派的批次核对，这里守的是写进仓库的结果）
  it('日、法、德、韩每一条都有自己的译文，也没有英文里已经不存在的键', () => {
    const own = ownDictionaryKeys(readFileSync(DICTIONARY_FILE, 'utf8'))
    const problems: string[] = []
    for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
      const expected = [...own.en].filter((key) => PLURAL_LOCALES.includes(locale) || !key.endsWith('.one'))
      const missing = expected.filter((key) => !own[locale].has(key))
      if (missing.length) problems.push(`${locale} 缺 ${missing.length} 条：${missing.slice(0, 12).join('、')}${missing.length > 12 ? ' …' : ''}`)
      const stray = [...own[locale]].filter((key) => !own.en.has(key))
      if (stray.length) problems.push(`${locale} 多出英文里没有的键：${stray.slice(0, 12).join('、')}`)
    }
    // 键在、译文却是整句英文的，上面查不出来。日文、韩文不用拉丁字母写句子：译文与英文整条相同、又有两个以上英文单词的，当作没翻；
    // 法文、德文与英文同源的词很多（Actions、Status、Description），只在整条相同又有四个以上英文单词时才报。
    // 占位符里的名字（{name}）不算单词；日文、韩文用不到单数词条，它们并进来的英文 .one 不查
    for (const [locale, wordsNeeded] of [
      ['ja', 2],
      ['ko', 2],
      ['fr', 4],
      ['de', 4],
    ] as const) {
      for (const [key, value] of Object.entries(dictionaries[locale])) {
        if (key.endsWith('.one') && (locale === 'ja' || locale === 'ko')) continue
        const words = value.replace(/\{[a-zA-Z0-9_]+\}/g, ' ').match(/[A-Za-z]{3,}/g) ?? []
        if (value === dictionaries.en[key] && words.length >= wordsNeeded) problems.push(`${locale} 没翻：${key}`)
      }
    }
    expect(problems).toEqual([])
  })

  // 界面文字里出现汉字，多半是把中文的取值原样留在了那一种语言里。例外只有点名了数据里原样存的中文名的那几条：
  // 导入配置里「客户BOM」是客户工作表的页签名，几种语言都照原样写它。日文本来就用汉字，不查
  it('英文、法文、德文、韩文的取值里没有汉字（点名中文数据名的除外）', () => {
    const namesChineseData = new Set(['ip.sheet.auto'])
    const problems: string[] = []
    for (const locale of ['en', 'fr', 'de', 'ko'] as const) {
      for (const [key, value] of Object.entries(dictionaries[locale])) {
        if (!namesChineseData.has(key) && /[\u3400-\u9fff]/.test(value)) problems.push(`${locale} ${key}: ${value}`)
      }
    }
    expect(problems).toEqual([])
  })

  // 「{数量} 复数名词」的英文词条：数量是 1 时要换成单数——词条给一份「键.one」（英文、法文、德文各一条），
  // 调用处经 countText(locale, 键, n) 取，或经取词函数用 { n } 填数量（translatorFor 与 countText 是同一条规则）。
  // 一个句子里有好几个数量的，改成「叫法在前、数量在后」（Lines: 12 in total, …），不随数量变。
  // 下面登记的是不改的，各写明理由；新写一条带数量的词条时，要么给 .one，要么改写法，要么在这里登记。
  // 键已经有了 .one、写法变了或者被删掉时这里会报出来，那时把这一行删掉
  const PLURAL_EXEMPT: Record<string, string> = {
    // 正则碰巧撞上的：占位后面那个词是动词的第三人称单数或别的词，不是数量名词
    'reason.truthConflict': 'conflicts 是动词',
    'reason.gear': 'has 是动词',
    'adm.ver.rulesOf': 'this 不是名词',
    'adm.customer.reason.preferenceMissing': 'does 是动词',
    'adm.customer.reason.preferenceArchived': 'is 是动词',
    'adm.customer.reason.preferenceOtherCustomer': 'belongs 是动词',
    'adm.ops.storageNote': 'reconciles 是动词',
    'rw.sub.reasonBody': 'is 是动词',
    'notif.email.review_assigned.line1': 'assigned 是动词',
    // 数量不会是 1
    'srv.ok': '健康检查固定三项',
    'myRules.limit': 'PERSONAL_RULE_LIMIT = 50',
    'rpt.truth.note.truthLimit': '真值记录的上限是固定的常量（1000）',
    'usage.exportDays': '导出的窗口只有 7 / 30 / 90 天',
    'usage.window': '统计窗口 WINDOW_DAYS = 7',
    'usage.col.requests': '统计窗口 WINDOW_DAYS = 7',
    'usage.col.conversions': '统计窗口 WINDOW_DAYS = 7',
    'usage.recentDays': '统计窗口 WINDOW_DAYS = 7',
    'rpt.lastDays': '报表的窗口只有 7 / 30 / 90 / 365 天',
    'rpt.trendTitle': '报表的窗口只有 7 / 30 / 90 / 365 天',
    'adm.int.usageTitle': '统计窗口 USAGE_WINDOW_DAYS = 7',
    'adm.int.usageSummary': '统计窗口 USAGE_WINDOW_DAYS = 7',
    'adm.int.col.endpoint': '统计窗口 USAGE_WINDOW_DAYS = 7',
  }
  it('英文词条里「数量 + 复数名词」的句子都有单数词条，或者登记了不改的理由', () => {
    const countNoun = /\{[a-zA-Z0-9_]+\} (?:[a-z]+ )?[a-z]+s\b/
    const problems: string[] = []
    const matched = new Set<string>()
    let withSingular = 0
    for (const [key, value] of Object.entries(dictionaries.en)) {
      if (key.endsWith('.one') || typeof value !== 'string' || !countNoun.test(value)) continue
      matched.add(key)
      if (dictionaries.en[`${key}.one`] !== undefined) withSingular += 1
      else if (!(key in PLURAL_EXEMPT)) problems.push(`没有单数词条，也没有登记理由  ${key}  ${value}`)
    }
    for (const key of Object.keys(PLURAL_EXEMPT)) {
      if (!matched.has(key)) problems.push(`登记的理由用不上了（已经有了 .one、写法变了或者键不在了），从清单里删掉  ${key}`)
    }
    expect(problems, 'PLURAL_BACKLOG').toEqual([])
    // 守护自己不空转：带单数词条的与登记理由的都还有一批
    expect(withSingular).toBeGreaterThan(40)
    expect(Object.keys(PLURAL_EXEMPT).length).toBeGreaterThan(20)
  })

  // 这些键是按取值拼出来或按数组取的，上面的字面量扫描查不到：匹配依据摘要（reason.*）与导出里的表名、表头、取值
  // （exp.*、dp.*、qx.*、预置模板与示例数据的键）在六种语言里都要有，缺了导出文件里就露出键名
  it('匹配依据摘要与导出用到的键在六种语言里都有', async () => {
    const { REASON_SUMMARY_KEYS } = await import('@/modules/matching/client')
    const { EXPORT_TEMPLATE_PRESETS } = await import('@/modules/bom/client')
    const keys = new Set<string>(REASON_SUMMARY_KEYS.map((name) => `reason.${name}`))
    for (const preset of EXPORT_TEMPLATE_PRESETS) {
      keys.add(`et.preset.${preset.id}.name`)
      keys.add(`et.preset.${preset.id}.about`)
      if (preset.fileNamePatternKey) keys.add(preset.fileNamePatternKey)
      for (const sheet of preset.sheets) {
        keys.add(sheet.nameKey)
        for (const column of sheet.columns) {
          keys.add(column.headerKey)
          if (column.defaultValueKey) keys.add(column.defaultValueKey)
        }
      }
    }
    const sources = ['i18n/dictionaries.ts', 'modules/bom/services/exportLabels.ts', 'modules/matching/services/matchingLabels.ts', 'modules/bom/services/exportTemplateEngine.ts', 'modules/bom/services/conversionExport.ts', 'modules/conversion/services/deliveryPackages.ts', 'modules/quotation/services/exportExcel.ts']
    for (const file of sources) {
      const source = readFileSync(path.join(SOURCE_ROOT, file), 'utf8')
      // 导出这几处的 say('x') 取词：前缀跟着最近的那个 say 的定义走（汇总表是 exp.sum.、示例数据是 et.sample.，
      // 交付包与报价单的 say 就是 translatorFor，键是完整的）。先把这些调用换成完整的键并从原文里拿掉
      const stripped = source.replace(/\bsay\('[a-zA-Z0-9_.-]+'(?:,\s*\{[^}\n]*\})?\)/g, 'say(…)')
      for (const key of sayKeysOf(source)) keys.add(key)
      // 这几个文件里按命名空间写死的键：'exp.col.no'、`et.sample.${key}` 的各个后缀
      for (const match of stripped.matchAll(/'((?:reason|exp|dp|qx|et\.sample|et\.preset)\.[a-zA-Z0-9_.-]+)'/g)) keys.add(match[1])
    }
    expect(keys.size).toBeGreaterThan(150)
    // 用作工作表名的词条：Excel 的工作表名最多 31 个字符。超了的时候标准导出会被截断（「…Prüfun」），
    // 交付包与报价单直接拿它当表名，会写出 Excel 打不开的文件
    const sheetNameKeys = [...keys].filter((key) => key.includes('.sheet.'))
    for (const key of ['exp.conversionName', 'qd.gaps.savings', 'et.blank.sheetName']) sheetNameKeys.push(key)
    expect(sheetNameKeys).toEqual(
      expect.arrayContaining(['exp.conversionName', 'exp.sheet.review', 'dp.sheet.result', 'dp.sheet.report', 'dp.sheet.unmatched', 'qx.sheet.quote', 'qx.sheet.rates']),
    )
    const tooLong = sheetNameKeys.flatMap((key) =>
      (Object.keys(dictionaries) as (keyof typeof dictionaries)[])
        .filter((locale) => Array.from(dictionaries[locale][key] ?? '').length > 31)
        .map((locale) => `${locale} ${key}（${Array.from(dictionaries[locale][key] ?? '').length} 个字符）`),
    )
    expect(tooLong).toEqual([])
    const missing: string[] = []
    for (const key of keys) {
      for (const locale of Object.keys(dictionaries) as (keyof typeof dictionaries)[]) {
        if (!dictionaries[locale][key]) missing.push(`${locale} ${key}`)
      }
    }
    expect(missing).toEqual([])
  })
})
