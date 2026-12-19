import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 守护：原生 <select> 展开的 <option> 弹出列表在两种主题下都看得清（第 194 节的缺陷：
// 深色页头里语言下拉的弹出列表白底、文字却是继承来的浅色）。
// 弹出的选项列表是浏览器画的原生控件：页面不声明 color-scheme，浏览器按系统设置画
// （系统深色时，浅色页面的弹出控件也会被画成深色）；不给 <option> 自己的背景与文字色，
// 部分浏览器的弹出列表保持白底。这里直接查源码：styles.css 里主题对应的 color-scheme
// 规则与 option 的颜色规则、两份 tokens.css 深色块里的变量。
// 查不到的写法（只能靠浏览器看）：浏览器是否真的按 color-scheme 把弹出列表画成深色。

const SRC = path.resolve(import.meta.dirname, '..')

const STYLES = readFileSync(path.join(SRC, 'app/styles.css'), 'utf8')
const WORKBENCH_TOKENS = readFileSync(path.join(SRC, 'styles/tokens.css'), 'utf8')
const SITE_TOKENS = readFileSync(path.join(SRC, 'styles/site/tokens.css'), 'utf8')

// 取选择器命中的规则块：从选择器起点截到下一个 }（这几处都是一层的普通规则，没有嵌套花括号）
const ruleBlocks = (css: string, selector: RegExp): string[] =>
  [...css.matchAll(selector)].map(({ index }) => {
    const end = css.indexOf('}', index)
    return end < 0 ? css.slice(index) : css.slice(index, end + 1)
  })

// 主题属性选择器：单双引号都认（data-theme='dark' / data-theme="dark"）
const themeSelector = (theme: string) => new RegExp(`html\\[data-theme=(['"])${theme}\\1\\]`, 'g')
// tokens.css 的深色块没有 html 前缀
const darkBlock = /\[data-theme=(['"])dark\1\]\s*\{/g

describe('原生下拉的主题配色（深色下弹出的选项列表看得清）', () => {
  it('styles.css 里深浅主题各有一条 html[data-theme] 的 color-scheme 规则', () => {
    for (const theme of ['light', 'dark'] as const) {
      const blocks = ruleBlocks(STYLES, themeSelector(theme))
      expect(blocks.length, `html[data-theme='${theme}'] 的规则要存在`).toBeGreaterThan(0)
      expect(
        blocks.some((block) => block.includes(`color-scheme: ${theme}`)),
        `html[data-theme='${theme}'] 的声明块里要写 color-scheme: ${theme}（弹出的原生控件跟主题走，亮色不跟随系统设置）`,
      ).toBe(true)
    }
  })

  it('styles.css 的 option 规则在同一个声明块里同时写全背景色与文字色', () => {
    // (?<![\w-]) 避免命中 .xxx-option 这类类名；(?=[\s,{]) 避免命中注释里的 <option>（后面不是选择器结尾）
    const blocks = ruleBlocks(STYLES, /(?<![\w-])option(?=[\s,{])/gi)
    expect(blocks.length, '全局 option 规则要存在').toBeGreaterThan(0)
    expect(
      blocks.some((block) => /background\s*:/.test(block) && /(?<![-\w])color\s*:/.test(block)),
      'option 的声明块里要同时写 background 与 color（弹出列表的底与字都用主题变量）',
    ).toBe(true)
  })

  it('工作台 tokens 的深色块定义了 --surface 与 --text（option 在深色下的底与字）', () => {
    const blocks = ruleBlocks(WORKBENCH_TOKENS, darkBlock)
    expect(blocks.length, 'styles/tokens.css 的深色块要存在').toBeGreaterThan(0)
    expect(blocks.some((block) => block.includes('--surface:')), '深色块里要定义 --surface').toBe(true)
    expect(blocks.some((block) => block.includes('--text:')), '深色块里要定义 --text').toBe(true)
  })

  it('官网 tokens 的深色块存在；官网与登录页同时加载工作台令牌，--surface/--text 在公共页面也有深色取值', () => {
    // 官网 tokens 只定 --site-* 的深色覆盖（颜色从工作台令牌派生，见文件头注释），所以
    // 公共页面的 --surface/--text 来自 styles.css 引入的工作台 tokens——布局里两份都要引
    const blocks = ruleBlocks(SITE_TOKENS, darkBlock)
    expect(blocks.length, 'styles/site/tokens.css 的深色块要存在').toBeGreaterThan(0)

    for (const layout of ['app/(site)/layout.tsx', 'app/(auth)/layout.tsx']) {
      const source = readFileSync(path.join(SRC, layout), 'utf8')
      expect(source, `${layout} 要引入 ../styles.css（工作台令牌）`).toContain(`import '../styles.css'`)
      expect(source, `${layout} 要引入 ../site.css`).toContain(`import '../site.css'`)
    }
  })
})
