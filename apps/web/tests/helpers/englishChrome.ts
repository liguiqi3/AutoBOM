import { expect, type Page } from '@playwright/test'

// 英文界面走查的小工具（词典第三轮起，四类方案与导出模板的页面用）。
// 采集页面上的界面文字——只取可见元素；数据（客户名、配置名、物料、表体单元格、样本文件里的中文表头）不在采集范围里，
// 由各用例自己选选择器、把放着数据的下拉与提示排除在外。
// 断言上都带用例给的短说明：反向验证的判定串用的是说明，端到端的输出只留末尾若干行、收到的文本不一定还在
export const cjk = /[\u3400-\u9fff]/
const unfilledPlaceholder = /\{\w+\}/
// 默认连这三个属性一起采集：输入框的占位、悬停提示、无障碍名称
const defaultAttributes = ['placeholder', 'title', 'aria-label']

export type EnglishScope = {
  // 采集哪些元素的文字（选择器，都限定在 main 里）
  text: string
  // 另外采集哪些属性；不给就用默认的三个
  attributes?: string[]
  // 这些容器里的元素不采集（数据会出现在里面的下拉选项、悬停提示上，例如客户下拉）
  notWithin?: string
  // 文字的选择器限定在哪个容器里（默认 main）。Payload 后台的页面没有 main 元素：后台上的走查传空串，
  // 选择器自己写全（例如 [data-testid="..."] dt）；注意选择器清单里只有第一项会带上容器的前缀
  within?: string
}

const collect = (page: Page, scope: EnglishScope): Promise<string[]> =>
  page.evaluate(
    ({ text, attributes, notWithin, within }) => {
      const visible = (element: Element) => element.getBoundingClientRect().width > 0
      // 页头的语言切换器是自绘列表（触发按钮 + 展开的菜单，都在 .lang-switch 里）：按钮与每个选项都写成
      // 语言自己的名字（中文、日本語…），是有意的，不算夹杂中文
      const excluded = [...document.querySelectorAll('.lang-switch'), ...(notWithin ? [...document.querySelectorAll(notWithin)] : [])]
      const inScope = (element: Element) => visible(element) && !excluded.some((container) => container.contains(element))
      const out: string[] = []
      for (const element of document.querySelectorAll(`${within ? `${within} ` : ''}${text}`)) if (inScope(element)) out.push((element.textContent || '').trim())
      for (const name of attributes) for (const element of document.querySelectorAll(`main [${name}]`)) if (inScope(element)) out.push(element.getAttribute(name) || '')
      // 可见的下拉连同选项、分组名一起算（收起的下拉里选项量不出宽度，按「下拉可见」算）；datalist 里的候选项是数据，不在此列
      for (const select of document.querySelectorAll<HTMLSelectElement>('main select')) {
        if (!inScope(select)) continue
        for (const group of select.querySelectorAll('optgroup')) out.push(group.label)
        for (const option of select.options) out.push(option.textContent || '')
      }
      return out.filter(Boolean)
    },
    { text: scope.text, attributes: scope.attributes ?? defaultAttributes, notWithin: scope.notWithin ?? '', within: scope.within ?? 'main' },
  )

// 某些可见元素的文字（选择器限定在 main 里），给要逐字断言的地方用
export const visibleTexts = (page: Page, selector: string): Promise<string[]> =>
  page.locator(`main ${selector}`).evaluateAll((nodes) =>
    nodes.filter((node) => node.getBoundingClientRect().width > 0).map((node) => (node.textContent || '').trim()).filter(Boolean),
  )

// 页面上的界面文字里没有中文，也没有没填的 {占位符}（词典里的 {n} 没替换时，哪种语言都会原样露出来）
export const expectEnglish = async (page: Page, label: string, scope: EnglishScope, minimum = 3): Promise<string[]> => {
  const texts = await collect(page, scope)
  expect(texts.length, `${label}_TEXTS`).toBeGreaterThan(minimum)
  expect(texts.filter((item) => cjk.test(item)), `${label}_CHROME`).toEqual([])
  expect(texts.filter((item) => unfilledPlaceholder.test(item)), `${label}_PLACEHOLDER`).toEqual([])
  return texts
}
