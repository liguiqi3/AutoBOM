import { describe, expect, it } from 'vitest'

import { isActivatable, isTypingTarget } from './keyboard'

const make = (html: string) => {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

// 三个对比页与复核台的全局快捷键共用这两条判断（清单第 189 节：点过勾选框之后焦点留在它上面，↑↓ 还要能走）
describe('快捷键与焦点', () => {
  it('焦点在能打字的控件里时不响应：输入框、文本域、下拉框、可编辑区域', () => {
    const host = make('<input type="text" /><input type="search" /><input type="number" /><input /><textarea></textarea><select></select><div contenteditable="true"></div>')
    for (const element of host.children) expect(isTypingTarget(element)).toBe(true)
  })

  it('勾选框、单选、文件、按钮这类输入框上按键不是打字，别的元素与空目标也不算', () => {
    const host = make('<input type="checkbox" /><input type="radio" /><input type="file" /><input type="button" /><input type="submit" /><input type="range" /><button></button><td></td>')
    for (const element of host.children) expect(isTypingTarget(element)).toBe(false)
    expect(isTypingTarget(null)).toBe(false)
    expect(isTypingTarget(document.createTextNode('文字'))).toBe(false)
  })

  it('焦点在按钮、链接、勾选框、单选上（包括它们里面的文字）时，空格与回车是点它', () => {
    const host = make('<button><span>确认</span></button><a href="/x"><span>复核</span></a><label><input type="checkbox" /><span>选择这一行</span></label><input type="radio" /><td></td><p></p>')
    expect(isActivatable(host.querySelector('button span'))).toBe(true)
    expect(isActivatable(host.querySelector('a span'))).toBe(true)
    expect(isActivatable(host.querySelector('input[type="checkbox"]'))).toBe(true)
    expect(isActivatable(host.querySelector('input[type="radio"]'))).toBe(true)
    expect(isActivatable(host.querySelector('td'))).toBe(false)
    expect(isActivatable(host.querySelector('p'))).toBe(false)
    expect(isActivatable(host.querySelector('label'))).toBe(false)
    expect(isActivatable(null)).toBe(false)
    expect(isActivatable(document.createTextNode('文字'))).toBe(false)
  })
})
