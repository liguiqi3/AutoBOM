import { expect, type Page } from '@playwright/test'

import type { Locale } from '../../src/i18n/config'

// 页头语言切换器的共用辅助（第 195 节起是自绘列表：触发按钮 + listbox，不再是原生 <select>）。
// 官网页头、工作台页头与登录页右上角都是同一个组件，选择器通用（.lang-switch 只在页头出现一处）。
// 打开下拉；已经开着就直接返回菜单
export const openLanguageMenu = async (page: Page) => {
  const trigger = page.locator('.lang-switch .lang-switch-trigger').first()
  await expect(trigger).toBeVisible()
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  }
  return page.locator('.lang-switch .lang-switch-menu').first()
}

// 选中某一种语言（按 data-locale 找选项）。选中后组件自己收起菜单、写两个 cookie（autobom-locale 与
// payload-lng，同一个值）并刷新路由；这里等到菜单收起即视为已提交
export const chooseLanguage = async (page: Page, locale: Locale) => {
  const menu = await openLanguageMenu(page)
  await menu.locator(`.lang-switch-option[data-locale='${locale}']`).click()
  await expect(page.locator('.lang-switch .lang-switch-trigger').first()).toHaveAttribute('aria-expanded', 'false')
}

export interface LanguageMenuPosition {
  // 菜单左缘减按钮左缘，像素
  leftGap: number
  // 菜单右缘离屏幕右边的距离，像素（负数是伸出了屏幕）
  rightSpace: number
  // 菜单左缘对齐按钮时放不放得下（组件留 8px 边距，与 LanguageSwitcher 的 VIEWPORT_MARGIN 一致）
  fits: boolean
}

// 量下拉菜单与触发按钮的左右位置。v2.30.1 起菜单的左缘贴着按钮的左缘（此前右缘对齐：菜单比按钮宽，向左伸出六七十像素，
// 看着像偏到了一边）；按钮离屏幕右边太近、菜单伸出屏幕时组件把菜单整体左移，右边留出边距
export const measureLanguageMenu = async (page: Page): Promise<LanguageMenuPosition> => {
  const menu = await openLanguageMenu(page)
  return menu.evaluate((node) => {
    const trigger = node.parentElement?.querySelector('.lang-switch-trigger')
    if (!trigger) throw new Error('语言菜单的外面没有找到触发按钮')
    const menuBox = node.getBoundingClientRect()
    const triggerBox = trigger.getBoundingClientRect()
    const viewport = document.documentElement.clientWidth
    const round = (value: number) => Math.round(value * 2) / 2
    return {
      leftGap: round(menuBox.left - triggerBox.left),
      rightSpace: round(viewport - menuBox.right),
      fits: triggerBox.left + menuBox.width + 8 <= viewport,
    }
  })
}

// 断言语言下拉的位置：左缘与按钮的左缘对齐，并且不伸出屏幕；按钮贴着屏幕右边时菜单整体左移，右边留出 8px 的边距。
// 量完按 Esc 收起菜单。560px 及以下菜单按样式表通栏贴在吸顶页头之下，不归这一条管
export const expectLanguageMenuAligned = async (page: Page, where: string) => {
  const position = await measureLanguageMenu(page)
  if (position.fits) {
    expect(position.leftGap, `${where}：语言菜单的左缘要与按钮的左缘对齐（差 ${position.leftGap}px）`).toBe(0)
  } else {
    expect(position.leftGap, `${where}：按钮贴着屏幕右边，菜单要整体左移（差 ${position.leftGap}px）`).toBeLessThan(0)
    expect(position.rightSpace, `${where}：菜单右边要留出 8px 的边距`).toBeGreaterThanOrEqual(7.5)
  }
  expect(position.rightSpace, `${where}：语言菜单伸出屏幕 ${-position.rightSpace}px`).toBeGreaterThanOrEqual(7.5)
  await page.keyboard.press('Escape')
  await expect(page.locator('.lang-switch .lang-switch-trigger').first()).toHaveAttribute('aria-expanded', 'false')
}
