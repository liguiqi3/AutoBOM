// 品牌标记的位图由这一幅 SVG 生成（清单第 188 节）：src/app/icon.svg 是唯一的原稿，Next 直接拿它当矢量图标；
// 浏览器标签页用的 favicon.ico（16 / 32 / 48 三档）与主屏图标 apple-icon.png（180，不带圆角，由系统自己裁）
// 在这里用 Chromium 渲染出来，产物进仓库。改了 SVG 之后跑一次 `pnpm --dir apps/web brand:icons`，把两个位图一起提交；
// 带 --check 只核对不写（与仓库里的位图不一样时退出码 1）。
// 渲染用的是开发依赖里的 Chromium（@playwright/test 带的），不需要起应用、不联网。
// 注：不同版本的 Chromium 渲染出的字节可能不一样，所以「与原稿逐字节一致」的核对不进持续集成，只在本机改原稿时用。
import { chromium } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app')
const FAVICON_SIZES = [16, 32, 48]
const APPLE_ICON_SIZE = 180
const svg = await fs.readFile(path.join(APP, 'icon.svg'), 'utf8')

// 把原稿改成指定尺寸（画面坐标是 32 单位的 viewBox，尺寸只改显示大小）：标签页图标保留圆角，主屏图标不保留
const artAt = (size, corner) =>
  svg
    .replace('width="32" height="32"', `width="${size}" height="${size}"`)
    .replace('rx="8"', `rx="${corner}"`)
    .replace(' role="img" aria-label="AutoBOM"', '')

const render = async (browser, size, corner) => {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block}</style>${artAt(size, corner)}`)
  const buffer = await page.screenshot({ omitBackground: true, type: 'png' })
  await page.close()
  return buffer
}

// ICO 文件头 + 目录项，里面放 PNG（Vista 起的系统与各浏览器都认）
const makeIco = (images) => {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  const directory = Buffer.alloc(16 * images.length)
  let offset = 6 + directory.length
  images.forEach((image, index) => {
    const at = index * 16
    directory.writeUInt8(image.size, at)
    directory.writeUInt8(image.size, at + 1)
    directory.writeUInt16LE(1, at + 4)
    directory.writeUInt16LE(32, at + 6)
    directory.writeUInt32LE(image.png.length, at + 8)
    directory.writeUInt32LE(offset, at + 12)
    offset += image.png.length
  })
  return Buffer.concat([header, directory, ...images.map((image) => image.png)])
}

const check = process.argv.includes('--check')
const browser = await chromium.launch()
try {
  const outputs = [
    ['favicon.ico', makeIco(await Promise.all(FAVICON_SIZES.map(async (size) => ({ size, png: await render(browser, size, 8) }))))],
    ['apple-icon.png', await render(browser, APPLE_ICON_SIZE, 0)],
  ]
  let same = true
  for (const [name, buffer] of outputs) {
    const target = path.join(APP, name)
    if (check) {
      const current = await fs.readFile(target).catch(() => null)
      const identical = current !== null && current.equals(buffer)
      same = same && identical
      console.log(`${name}：${identical ? '与仓库里的一样' : '与仓库里的不一样'}（${buffer.length} 字节）`)
    } else {
      await fs.writeFile(target, buffer)
      console.log(`${name}：${buffer.length} 字节`)
    }
  }
  if (check && !same) process.exitCode = 1
} finally {
  await browser.close()
}
