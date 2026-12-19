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
