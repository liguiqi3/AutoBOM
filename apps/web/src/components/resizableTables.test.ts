import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 守护：工作台里每一张表格、后台自定义页面上每一张表格都接了列宽拖拽（components/ResizableTable.tsx）。
// 逐个 .tsx 找 <table，往上找最近的一层包装：是 <ResizableTable …> 才算接了；还是裸的外层
// （工作台的 <div className="table-wrap …>、后台的 <div className="ab__table-wrap …> 这几种）的记在 EXEMPT 里，带上理由与张数。
// 新写一张表却忘了换包装、或者把登记过的例外改没了，这里都会失败。
// 另外核对 storageKey：写死的键全应用不重复（两张表共用一个键会互相还原对方的列宽），
// 写法是「小写英文与数字，词之间用 - 连、组之间用 . 分」，每个 <ResizableTable> 都给了键。
// 查不到的写法（只能靠端到端用例）：同一个 <ResizableTable> 元素渲染出多张表（放在 .map 里）、
// 表头第一行有跨列单元格的表（组件自己不做拖拽）。
// Payload 自带的列表与文档页上的表不是我们写的，不在这一条里。

const SOURCE = path.resolve(import.meta.dirname, '..')
const WORKBENCH = path.join(SOURCE, 'app/(workbench)')
const ADMIN = path.join(SOURCE, 'components/admin')
// 工作台之外、画在工作台页面上的表
const ALSO_SCANNED = ['components/BomLifecycleBar.tsx']

// 没接的表：路径相对 src，张数要跟源码里对得上
const EXEMPT: Record<string, { count: number; reason: string }> = {
  'app/(workbench)/help/HelpBrowser.tsx': { count: 1, reason: '帮助中心的内容表：列跟着每个内容块变，没有固定的一组列' },
  'app/(workbench)/export-templates/ExportTemplateEditor.tsx': { count: 1, reason: '导出模板的预览表：列跟着被预览的工作表变' },
  'app/(workbench)/quotations/[id]/QuotationDetail.tsx': { count: 1, reason: '报价单「汇总」页签的几个小表：同一个渲染函数画好几张列数不同的表，共用一个键会互相还原' },
  'app/(workbench)/materials/governance/page.tsx': { count: 1, reason: '物料治理「疑似重复」按簇各画一张表：同一个元素渲染出多张，键会串' },
  'components/admin/OpsView.tsx': { count: 1, reason: '运维台「系统诊断」那张表没有表头行（只有键与值两列的行），没有表头就无处拖' },
}

// 裸的外层：工作台与后台自定义页面各用各的类名（后台的滚动、限高由 custom.scss 管）。
// 只认 <div 开头的：包装组件自己也可以带这些类名（后台把外层的类名原样交给 <ResizableTable className="ab__table-wrap">，多行写法时类名单独占一行）
const RAW = /<div className="(?:table-wrap(?![-\w])|ab__table-wrap|ab-table-wrap|ab-bench__table-wrap|ab-cmp__scroll)/
const RESIZABLE = /<ResizableTable(?=[\s>]|$)/

const slash = (value: string) => value.split(path.sep).join('/')

const listTsx = (dir: string): string[] => {
  const found: string[] = []
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) found.push(...listTsx(full))
    else if (name.endsWith('.tsx')) found.push(slash(full))
  }
  return found
}

describe('工作台与后台自定义页面的表格都接了列宽拖拽', () => {
  const files = [...listTsx(WORKBENCH), ...listTsx(ADMIN), ...ALSO_SCANNED.map((file) => slash(path.join(SOURCE, file)))]

  it('每一张 <table> 的外面是 <ResizableTable>；没接的登记在这里并写明理由', () => {
    const problems: string[] = []
    const rawCounts = new Map<string, number>()
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/)
      const relative = slash(path.relative(SOURCE, file))
      lines.forEach((line, index) => {
        const tableAt = line.search(/<table[\s>]/)
        if (tableAt < 0) return
        // 先看同一行里 <table 前面的部分（包装与表格写在同一行的写法），再往上 8 行找最近的一层包装
        let wrapper: 'resizable' | 'raw' | null = null
        const head = line.slice(0, tableAt)
        if (RESIZABLE.test(head)) wrapper = 'resizable'
        else if (RAW.test(head)) wrapper = 'raw'
        for (let at = index - 1; wrapper === null && at >= Math.max(0, index - 8); at -= 1) {
          if (RESIZABLE.test(lines[at])) wrapper = 'resizable'
          else if (RAW.test(lines[at])) wrapper = 'raw'
        }
        if (wrapper === 'raw') rawCounts.set(relative, (rawCounts.get(relative) ?? 0) + 1)
        else if (wrapper !== 'resizable') problems.push(`${relative}:${index + 1}：这一张 <table> 的外面 8 行里既没有 <ResizableTable>，也没有登记过的裸外层`)
      })
    }
    // 登记过的例外还在，张数对得上
    for (const [relative, entry] of Object.entries(EXEMPT)) {
      const actual = rawCounts.get(relative) ?? 0
      if (actual !== entry.count) problems.push(`${relative}：登记了 ${entry.count} 张没接的表，源码里是 ${actual} 张`)
    }
    // 没登记的文件里不许再有裸的包装
    for (const [relative, count] of rawCounts) {
      if (!EXEMPT[relative]) problems.push(`${relative}：有 ${count} 张表没接列宽拖拽（把外层的 <div className="table-wrap"> 换成 <ResizableTable storageKey="…">；确实不该接的登记进 EXEMPT 并写明理由）`)
    }
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('storageKey 写死、全应用不重复，只用小写英文数字与 - 和 .', () => {
    const problems: string[] = []
    const owners = new Map<string, string>()
    for (const file of listTsx(SOURCE)) {
      const text = readFileSync(file, 'utf8')
      if (!text.includes('<ResizableTable')) continue
      const relative = slash(path.relative(SOURCE, file))
      const usages = (text.match(/<ResizableTable[\s>]/g) ?? []).length
      const keys = [...text.matchAll(/\bstorageKey="([^"]*)"/g)].map((match) => match[1])
      if (keys.length !== usages) problems.push(`${relative}：${usages} 处 <ResizableTable>，${keys.length} 个写死的 storageKey（键要写成字符串字面量）`)
      if (/\bstorageKey=\{/.test(text)) problems.push(`${relative}：storageKey 是运行时拼出来的，要写死`)
      for (const key of keys) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/.test(key)) problems.push(`${relative}：storageKey「${key}」的写法不对（小写英文与数字，词之间用 - 连、组之间用 . 分）`)
        const before = owners.get(key)
        if (before) problems.push(`storageKey「${key}」用了两次：${before} 与 ${relative}`)
        owners.set(key, relative)
      }
    }
    expect(problems, problems.join('\n')).toEqual([])
    // 这一刻全应用接了的表与键：116 张（工作台 90 张 = 列表页 17 张 + 详情页与工作台 53 张 + 并排差异表 3 张
    // + 加工费规则库的版本、基线、检查项与代码映射 4 张 + 报价详情的可制造性评审 1 张 + BOM焊接的板子列表与板子工作台 2 张
    // + 我的收藏与我的 BOM 2 张 + 账号安全页的企业账号块 1 张 + 我的物料库 4 张〔清单、成员、修订历史、复用报告〕 + 客户列表 1 张 + 报表质量趋势 1 张、按客户 / 规则版本拆分 2 张；后台自定义页面 26 张〔含运维台容量与多实例、容量与会话趋势〕）
    expect(owners.size).toBe(116)
    // 后台的键都归在 admin. 这一组下面
    expect([...owners.keys()].filter((key) => key.startsWith('admin.')).length).toBe(26)
  })

  it('组件自己的样式表带着拖拽要的规则，热区的宽与组件里的 EDGE 一致', () => {
    const component = readFileSync(path.join(SOURCE, 'components/ResizableTable.tsx'), 'utf8')
    const sheet = readFileSync(path.join(SOURCE, 'components/ResizableTable.module.css'), 'utf8')
    const edge = /^const EDGE = (\d+)$/m.exec(component)
    if (!edge) throw new Error('ResizableTable.tsx 里找不到「const EDGE = 数字」')
    const handle = /\.wrap :where\(thead th\)::after \{[^}]*\}/.exec(sheet)
    if (!handle) throw new Error('ResizableTable.module.css 里找不到表头热区的规则（.wrap :where(thead th)::after）')
    const width = /width: (\d+)px;/.exec(handle[0])
    if (!width) throw new Error('热区的规则里没有写宽度')
    // 热区 6 像素：组件按「指针离表头右缘不超过 EDGE 像素」认抓住了列边，样式里的热区要一样宽
    expect(Number(width[1])).toBe(Number(edge[1]))
    expect(handle[0]).toContain('cursor: col-resize')
    // 表头单元格要是定位元素，伪元素才贴在它的右缘上
    expect(sheet).toMatch(/\.wrap :where\(thead th\) \{[^}]*position: relative;/)
    // 拖动之后表格是固定布局，锁定期间不设单元格的最大宽度（复核台的描述列靠最大宽度吃余量，固定布局下会被压没）。
    // is-col-locked 与 is-resizing 是组件用 classList 加上去的：在 CSS Module 里要写成 :global(…)，
    // 不然会被当成这份样式表自己的类、改掉名字，规则就对不上（第 176 节的工作台端到端抓到过一次）
    expect(sheet).toMatch(/\.wrap table:global\(\.is-col-locked\) th,\s*\.wrap table:global\(\.is-col-locked\) td \{[^}]*max-width: none;/)
    expect(sheet).toMatch(/\.wrap :where\(thead th:global\(\.is-resizing\)\)::after/)
    // 这份样式表里只有 .wrap 是它自己的类（组件经 styles.wrap 用它）；别的类名都必须包在 :global(…) 里
    const classes = [...sheet.replace(/:global\([^)]*\)/g, '').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((match) => match[1])
    expect([...new Set(classes)]).toEqual(['wrap'])
    // 这三条规则只写在组件的样式表里：工作台的全局样式表里再写一份，两处会走样
    const workbench = readFileSync(path.join(SOURCE, 'app/styles.css'), 'utf8')
    expect(workbench.includes('table-wrap--resizable')).toBe(false)
  })
})
