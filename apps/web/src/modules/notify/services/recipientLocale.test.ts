import { describe, expect, it } from 'vitest'

import { imLocalesFor, localeForRecipient } from './recipientLocale'

// 接收人的通知语言（清单第 160 节）：纯函数部分。查库与发信在集成用例里（tests/int/notificationLocaleMail.int.spec.ts）

describe('接收人的通知语言', () => {
  it('账号上记了语言的按记的；没记的、记的写法不认识的、账号已经不在的按系统默认语言（中文）', () => {
    const preferred = new Map([['en-user', 'en'], ['ko-user', 'ko'], ['broken', 'xx']])
    expect(localeForRecipient(preferred, 'en-user')).toBe('en')
    expect(localeForRecipient(preferred, 'ko-user')).toBe('ko')
    expect(localeForRecipient(preferred, 'unset')).toBe('zh')
    expect(localeForRecipient(preferred, 'broken')).toBe('zh')
    expect(localeForRecipient(preferred, 'deleted-user')).toBe('zh')
    // 查库失败时调用方给的是一张空表：全部按系统默认语言
    expect(localeForRecipient(new Map(), 'en-user')).toBe('zh')
  })

  it('群机器人推送的语言：通知到的人有几种语言就推几条，先后按第一次出现的；一个人也没通知到时按系统默认语言', () => {
    expect(imLocalesFor(new Map([['a', 'en'], ['b', 'de'], ['c', 'en'], ['d', 'zh']]))).toEqual(['en', 'de', 'zh'])
    expect(imLocalesFor(new Map([['a', 'ko']]))).toEqual(['ko'])
    expect(imLocalesFor(new Map())).toEqual(['zh'])
  })

  it('同一种语言的接收人再多也只推一条', () => {
    const many = new Map(['a', 'b', 'c', 'd', 'e'].map((id) => [id, 'fr'] as const))
    expect(imLocalesFor(many)).toEqual(['fr'])
  })
})
