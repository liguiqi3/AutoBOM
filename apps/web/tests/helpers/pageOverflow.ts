import { expect, type Page } from '@playwright/test'

// 页面级横向溢出的量法与失败信息（第 195 节的补丁）：只量数字不够——云端检查红了之后，日志里只有一句「de 360」，
// 要把那一轮的失败现场下载下来才看得出是哪一块伸出了屏幕。

export interface PageOverflowReport {
  // 文档的 scrollWidth 减去视口宽度，像素；0 表示没有横向滚动
  overflow: number
  // 有溢出时伸出屏幕的那一块（标签与类名组成的路径、右边超出多少像素），最多三块
  culprits: string[]
}

// 量页面级的横向溢出；有溢出时用「逐层隐藏」找出伸出屏幕的那一块：在当前这一块里，隐藏哪个子元素能让溢出减得最多，
// 就进到它里面继续找；没有子元素能再减小时，当前这个元素就是伸出它父元素的那一块。
// 只报标签、类名与位置，不报页面上的文字（失败信息会进日志；在线演示页上有公开的试用账号）。
export const measurePageOverflow = (page: Page): Promise<PageOverflowReport> =>
  page.evaluate(() => {
    const docEl = document.documentElement
    const viewport = docEl.clientWidth
    const docOver = () => docEl.scrollWidth - docEl.clientWidth
    const overflow = docOver()
    const culprits: string[] = []
    const label = (el: Element) => {
      const parts: string[] = []
      let node: Element | null = el
      for (let depth = 0; depth < 5 && node && node !== document.body; depth += 1) {
        const cls =
          typeof node.className === 'string' ? node.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : ''
        parts.unshift(node.tagName.toLowerCase() + (cls ? `.${cls}` : ''))
        node = node.parentElement
      }
      const rect = el.getBoundingClientRect()
      return `${parts.join(' > ')}（右边超出 ${Math.round(rect.right - viewport)} 像素，宽 ${Math.round(rect.width)} 像素）`
    }
    const hidden: HTMLElement[] = []
    for (let round = 0; round < 3 && overflow > 0 && docOver() > 0; round += 1) {
      let node: Element = document.body
      for (let depth = 0; depth < 16; depth += 1) {
        let best: Element | null = null
        let bestOver = docOver()
        for (const child of Array.from(node.children)) {
          const previous = (child as HTMLElement).style.display
          ;(child as HTMLElement).style.display = 'none'
          const after = docOver()
          ;(child as HTMLElement).style.display = previous
          if (after < bestOver) {
            best = child
            bestOver = after
          }
        }
        if (!best) break
        node = best
      }
      if (node !== document.body) culprits.push(label(node))
      hidden.push(node as HTMLElement)
      ;(node as HTMLElement).style.display = 'none'
    }
    for (const el of hidden) el.style.display = ''
    return { overflow, culprits }
  })

// 失败信息：「/solutions 360px：页面横向溢出 25 像素；伸出屏幕的：div.facts > dl.wrap > div.fact（右边超出 9 像素，宽 264 像素）」
export const describePageOverflow = (report: PageOverflowReport) =>
  report.overflow <= 0
    ? '没有横向溢出'
    : `页面横向溢出 ${report.overflow} 像素；伸出屏幕的：${
        report.culprits.length ? report.culprits.join('；') : '（没定位到，可能是伪元素或单个长词）'
      }`

// 断言当前页面没有横向滚动；有就报出是哪一块
export const expectNoPageOverflow = async (page: Page, where: string) => {
  const report = await measurePageOverflow(page)
  expect(report.overflow, `${where}：${describePageOverflow(report)}`).toBeLessThanOrEqual(0)
}

// 页面上有没有官网页头：登录、注册这类页面用的是另一套没有导航的页头
const hasSiteHeader = async (page: Page) => (await page.locator('.site-header').count()) > 0

// 官网页头的分档（components/SiteHeaderFit.tsx 量完写在 .site-header 的 data-fit 上）：等脚本量完再往下量
export const expectSiteHeaderFit = async (page: Page, where: string) => {
  if (!(await hasSiteHeader(page))) return
  await expect(page.locator('.site-header'), `${where}：页头的分档还没有算出来`).toHaveAttribute(
    'data-fit',
    /^(full|nolabel|compact|auto)$/,
  )
}

export interface SiteHeaderShape {
  fit: string
  // 导航栏的高度（--site-nav-h）；页头只能这么高
  navHeight: number
  innerHeight: number
  actionsHeight: number
  // 账号区整块在页头里
  actionsInside: boolean
  // 文字折成两行的导航条目数（导航收在菜单里时是 0）
  wrappedLinks: number
  // 各块里下一层的元素伸出这一块盒子的像素数（导航的条目、账号区的控件；0 表示都在自己的盒子里）
  contentOutside: number
  // 相邻两块有没有压叠（品牌与导航、导航与账号区）
  overlapping: boolean
}

// 量官网页头的形状：页头没有长高、账号区只有一行、导航条目上的文字都是一行、各块的内容没有伸出自己的盒子、块与块没有压叠。
// 后两条最要紧：页头这一行放不下的时候，被挤窄的那一块（多半是靠右对齐的账号区）是从左边伸出自己的盒子、压到旁边那一块上，
// 页面并不因此出横向滚动、页头也不长高——只量页面溢出看不出来
export const measureSiteHeader = (page: Page): Promise<SiteHeaderShape> =>
  page.evaluate(() => {
    const header = document.querySelector('.site-header')
    const inner = document.querySelector('.site-header-inner')
    const brand = document.querySelector('.site-header .brand')
    const nav = document.querySelector('.site-nav')
    const actions = document.querySelector('.site-actions')
    if (!(header instanceof HTMLElement) || !(inner instanceof HTMLElement) || !(actions instanceof HTMLElement)) {
      throw new Error('页面上没有官网页头')
    }
    const innerBox = inner.getBoundingClientRect()
    const actionsBox = actions.getBoundingClientRect()
    const navHeight =
      Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--site-nav-h')) || innerBox.height
    // 导航收在菜单里的时候条目不渲染（没有矩形）
    const links = Array.from(document.querySelectorAll('.site-nav a')).filter((link) => link.getClientRects().length > 0)
    const wrappedLinks = links.filter((link) => {
      const range = document.createRange()
      range.selectNodeContents(link)
      return range.getClientRects().length !== 1
    })
    // 排出来的几块（品牌、导航、账号区；不显示的不算）与它们里面下一层的元素
    const items = [brand, nav, actions].filter((item): item is HTMLElement => item !== null && item.getClientRects().length > 0)
    const contentOutside = (item: HTMLElement) => {
      const box = item.getBoundingClientRect()
      const kids = Array.from(item.children).filter((kid) => kid.getClientRects().length > 0)
      if (!kids.length) return 0
      const left = Math.min(...kids.map((kid) => kid.getBoundingClientRect().left))
      const right = Math.max(...kids.map((kid) => kid.getBoundingClientRect().right))
      return Math.max(box.left - left, right - box.right, 0)
    }
    return {
      fit: header.dataset.fit ?? '',
      navHeight,
      innerHeight: innerBox.height,
      actionsHeight: actionsBox.height,
      actionsInside: actionsBox.top >= innerBox.top - 0.5 && actionsBox.bottom <= innerBox.bottom + 0.5,
      wrappedLinks: wrappedLinks.length,
      contentOutside: Math.round(Math.max(0, ...items.map(contentOutside))),
      overlapping: items.some((item, index) => {
        const next = items[index + 1]
        return next !== undefined && item.getBoundingClientRect().right > next.getBoundingClientRect().left + 0.5
      }),
    }
  })

// 断言各块的内容都在自己的盒子里、块与块没有压叠（没有分档的时候也量：兜底的排法只允许在高度里折行，不允许压叠）
export const expectSiteHeaderContained = async (page: Page, where: string) => {
  if (!(await hasSiteHeader(page))) return
  const shape = await measureSiteHeader(page)
  expect(shape.contentOutside, `${where}：页头里有内容伸出了它自己的那一块（${shape.contentOutside} 像素）`).toBeLessThanOrEqual(1)
  expect(shape.overlapping, `${where}：页头的两块压在一起了`).toBe(false)
}

// 断言页头的形状。980px 以下导航按样式表收在菜单里（分档是 auto），账号区可以折行，这里不量
export const expectSiteHeaderShape = async (page: Page, where: string) => {
  if (!(await hasSiteHeader(page))) return
  const shape = await measureSiteHeader(page)
  if (shape.fit === 'auto') return
  expect(shape.fit, `${where}：页头的分档`).toMatch(/^(full|nolabel|compact)$/)
  expect(shape.innerHeight, `${where}：页头长高了（${shape.innerHeight}px，导航栏的高度是 ${shape.navHeight}px）`).toBeLessThanOrEqual(
    shape.navHeight + 0.5,
  )
  expect(shape.actionsInside, `${where}：账号区伸出了页头`).toBe(true)
  expect(shape.actionsHeight, `${where}：账号区折成了两行（${shape.actionsHeight}px）`).toBeLessThanOrEqual(36.5)
  expect(shape.wrappedLinks, `${where}：导航条目上的文字折成了两行`).toBe(0)
  expect(shape.contentOutside, `${where}：页头里有内容伸出了它自己的那一块（${shape.contentOutside} 像素）`).toBeLessThanOrEqual(1)
  expect(shape.overlapping, `${where}：页头的两块压在一起了`).toBe(false)
}

// 把页面上的文字人为加宽（每个字符后面多加 0.12em）：开发机上有 Segoe UI 与苹方，云端检查的 Linux 机器上没有，文字落到
// 更宽的 DejaVu Sans 上——拿同一份字体量过，拉丁文字宽一到三成。这一招在哪种系统上都把文字加宽两成上下，本机也量得出那一类溢出。
// 样式只对当前这一份文档有效，每次 goto 之后要再加一次。加完通知一声「窗口变了」，页头的分档重新量，等它量完再返回。
export const widenPageText = async (page: Page) => {
  await page.addStyleTag({ content: 'html, body, body * { letter-spacing: 0.12em !important; }' })
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        window.dispatchEvent(new Event('resize'))
        requestAnimationFrame(() => requestAnimationFrame(() => done()))
      }),
  )
}
