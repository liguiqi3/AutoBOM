import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

// 文档站的表格复查（清单第 191 节）：每一张从 Markdown 来的表都包在能横向滚动的容器里，
// 列多的表在自己里面滚，不伸出正文列、不撑宽页面、不压到两侧的目录。2026-12-17 之前桌面宽度下表格直接铺开，
// 接口参考里 8 列的表在 1100 宽的窗口下伸出正文列 600 多像素，盖住了右侧的目录。
// 对着应用提供的 /docs（构建产物 apps/web/public/docs）逐页量：只量带表格的页面，三个宽度各量一遍；没有构建产物时跳过。
const base = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000'
const widths = [1440, 1280, 997, 390]

type Problem = string

const walk = (dir: string, acc: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'assets' && entry.name !== 'img') walk(full, acc)
    } else if (entry.name.endsWith('.html')) acc.push(full)
  }
  return acc
}

// 构建产物里带表格的页面：返回「相对路径（去掉 .html，index.html 当目录）」
const pagesWithTables = (docsDir: string): string[] => {
  const out: string[] = []
  for (const file of walk(docsDir)) {
    const name = path.basename(file)
    if (name === '404.html' || name === 'search.html') continue
    if (!fs.readFileSync(file, 'utf8').includes('<table')) continue
    let route = path.relative(docsDir, file).split(path.sep).join('/').replace(/index\.html$/, '').replace(/\.html$/, '')
    if (route && !route.endsWith('/')) route += '/'
    out.push(route)
  }
  return out.sort()
}

const measure = (page: Page) =>
  page.evaluate(() => {
    const article = document.querySelector('article') || document.querySelector('main')
    if (!article) return { missing: true, sideways: 0, problems: [] as string[] }
    const column = article.querySelector('.theme-doc-markdown') || article.querySelector('.markdown') || article
    const columnRect = column.getBoundingClientRect()
    const problems: string[] = []
    let index = 0
    for (const table of article.querySelectorAll('table')) {
      index += 1
      const wrap = table.closest('.table-wrap')
      if (!wrap) {
        // 没有被包住的表（组件里直接写的）：自己要是能滚动的块
        const style = getComputedStyle(table)
        if (style.display === 'table' && style.overflowX === 'visible') problems.push(`第 ${index} 张表没有被包住，也没有自己滚动`)
        continue
      }
      const rect = wrap.getBoundingClientRect()
      if (rect.right > columnRect.right + 1) problems.push(`第 ${index} 张表的容器伸出正文列右边 ${Math.round(rect.right - columnRect.right)} 像素`)
      if (rect.left < columnRect.left - 1) problems.push(`第 ${index} 张表的容器伸出正文列左边 ${Math.round(columnRect.left - rect.left)} 像素`)
    }
    return { missing: false, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, problems }
  })

test('docs: every table scrolls inside its own container and never leaves the article column', async ({ page }) => {
  // 端到端在 apps/web 下跑；文档站的构建产物在 public/docs（pnpm docs:build 或 pnpm build 生成）
  const docsDir = path.join(process.cwd(), 'public', 'docs')
  test.skip(!fs.existsSync(path.join(docsDir, 'index.html')), '没有文档站的构建产物（先跑 pnpm docs:build）')
  const routes = pagesWithTables(docsDir)
  expect(routes.length, '带表格的页面不应该是 0 个（构建产物不对）').toBeGreaterThan(0)
  test.setTimeout(600_000)

  const problems: Problem[] = []
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 })
    for (const route of routes) {
      const response = await page.goto(`${base}/docs/${route}`)
      if (!response || response.status() !== 200) {
        problems.push(`${width} 宽：/docs/${route} 打不开（${response ? response.status() : '没有响应'}）`)
        continue
      }
      const result = await measure(page)
      if (result.missing) {
        problems.push(`${width} 宽：/docs/${route} 页面上没有正文`)
        continue
      }
      if (result.sideways > 1) problems.push(`${width} 宽：/docs/${route} 整页横向滚动了 ${result.sideways} 像素`)
      for (const problem of result.problems) problems.push(`${width} 宽：/docs/${route} ${problem}`)
    }
  }
  expect(problems, problems.slice(0, 20).join('\n')).toEqual([])
})
