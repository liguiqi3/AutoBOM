import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { listboxKeyAction, type ListboxKeyState } from './languageSwitcherKeys'

// 语言切换器（自绘 listbox）的守卫：
//   1. 键位 → 动作的纯函数照 languageSwitcherKeys.ts 注释里的口径逐条核对；
//   2. 组件源码的几条硬契约（选择后写全两个 cookie、aria-expanded 跟着展开状态走、不再用原生 <select>、
//      选完刷新路由）——这几条类型检查查不出来，源码扫描直接断言（nativeSelectTheme.test.ts 同一套做法）。
const COMPONENT = readFileSync(path.resolve(import.meta.dirname, 'LanguageSwitcher.tsx'), 'utf8')
// 组件里的注释整行写（注释里会提到 <select>、router.refresh() 这些词）：扫描前把整行注释拿掉，只看代码本身
const CODE = COMPONENT.replace(/^[ \t]*\/\/[^\n]*$/gm, '')

const at = (overrides: Partial<ListboxKeyState>): ListboxKeyState => ({
  activeIndex: 1,
  count: 6,
  key: 'ArrowDown',
  open: true,
  ...overrides,
})

describe('语言切换器的键位口径', () => {
  it('收起时 ↑ / ↓ / 回车 / 空格都是打开，回车不直接选中', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ']) {
      const action = listboxKeyAction(at({ key, open: false }))
      // 反向验证的锚点：收起时回车必须是「打开」，不能一步选中（选错语言没有任何确认机会）
      expect(action, key).toEqual({ type: 'open' })
      expect(action.type === 'select', `${key} 不该在收起时选中`).toBe(false)
    }
    // 其余键不动
    for (const key of ['Escape', 'Tab', 'Home', 'End', 'a']) {
      expect(listboxKeyAction(at({ key, open: false })), key).toEqual({ type: 'none' })
    }
  })

  it('展开时 ↑ / ↓ 移动并到头停住，Home / End 跳到两端', () => {
    expect(listboxKeyAction(at({ key: 'ArrowDown' }))).toEqual({ type: 'move', to: 2 })
    expect(listboxKeyAction(at({ key: 'ArrowUp' }))).toEqual({ type: 'move', to: 0 })
    // 到头停住（不循环）
    expect(listboxKeyAction(at({ key: 'ArrowDown', activeIndex: 5 }))).toEqual({ type: 'move', to: 5 })
    expect(listboxKeyAction(at({ key: 'ArrowUp', activeIndex: 0 }))).toEqual({ type: 'move', to: 0 })
    expect(listboxKeyAction(at({ key: 'Home' }))).toEqual({ type: 'move', to: 0 })
    expect(listboxKeyAction(at({ key: 'End' }))).toEqual({ type: 'move', to: 5 })
    expect(listboxKeyAction(at({ key: 'End', activeIndex: 2, count: 1 }))).toEqual({ type: 'move', to: 0 })
  })

  it('展开时回车 / 空格选中高亮那一项，下标越界时夹回清单里', () => {
    expect(listboxKeyAction(at({ key: 'Enter' }))).toEqual({ type: 'select', index: 1 })
    expect(listboxKeyAction(at({ key: ' ' }))).toEqual({ type: 'select', index: 1 })
    expect(listboxKeyAction(at({ key: 'Enter', activeIndex: 9 }))).toEqual({ type: 'select', index: 5 })
    expect(listboxKeyAction(at({ key: 'Enter', activeIndex: -3 }))).toEqual({ type: 'select', index: 0 })
  })

  it('Esc 收起并回触发按钮，Tab 只收起不拦焦点，别的键不动', () => {
    expect(listboxKeyAction(at({ key: 'Escape' }))).toEqual({ type: 'close' })
    expect(listboxKeyAction(at({ key: 'Tab' }))).toEqual({ type: 'tabAway' })
    expect(listboxKeyAction(at({ key: 'a' }))).toEqual({ type: 'none' })
  })
})

describe('语言切换器组件的硬契约', () => {
  it('选中后把两个 cookie 都写成同一个值，再刷新路由', () => {
    // 反向验证的锚点：删掉任何一个 cookie 的写入、或漏掉 router.refresh()，这里都会红
    expect(CODE.includes('document.cookie = `${LOCALE_COOKIE}='), 'autobom-locale 要写').toBe(true)
    expect(CODE.includes('document.cookie = `${PAYLOAD_ADMIN_LOCALE_COOKIE}='), 'payload-lng 也要写（后台跟着同一个选择）').toBe(true)
    expect(CODE.indexOf('router.refresh()'), '两个 cookie 都写完之后才刷新').toBeGreaterThan(CODE.indexOf('document.cookie = `${PAYLOAD_ADMIN_LOCALE_COOKIE}='))
  })

  it('展开状态接在 aria-expanded 上，触发按钮声明 listbox', () => {
    // 反向验证的锚点：把 aria-expanded 改成写死的字符串（或删掉）仍能过类型检查，这里会红
    expect(CODE.includes('aria-expanded={open}'), 'aria-expanded 要跟着展开状态走').toBe(true)
    expect(CODE.includes('aria-haspopup="listbox"')).toBe(true)
    expect(CODE.includes('aria-controls={listId}')).toBe(true)
    expect(CODE.includes('aria-activedescendant=')).toBe(true)
  })

  it('不再渲染原生 <select>，选项仍然用各语言自己的名字', () => {
    expect(CODE.includes('<select'), '语言切换不再用原生 select（自绘列表）').toBe(false)
    expect(CODE.includes('<option')).toBe(false)
    expect(CODE.includes('LOCALE_META[locale].label'), '每种语言写成它自己的名字').toBe(true)
    expect(CODE.includes('LOCALE_META[shown].label'), '触发按钮上显示当前语言').toBe(true)
  })
})
