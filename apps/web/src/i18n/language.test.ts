import { describe, expect, it } from 'vitest'

import { translatorFor, translatorOf } from './language'

describe('按请求语言取词', () => {
  it('按语言取词，占位用参数填充', () => {
    const t = translatorFor('en')
    expect(t('adm.ver.candidate')).toMatch(/candidate/i)
    expect(t('adm.truth.reason.duplicate', { signature: 'A|R|C|P' })).toBe('An entry with the same signature already exists: A|R|C|P')
    // 不带参数时模板原样返回
    expect(t('adm.truth.reason.duplicate')).toBe('An entry with the same signature already exists: {signature}')
  })

  it('中文请求保持中文原文', () => {
    const t = translatorFor('zh')
    expect(t('adm.ver.reason.publishPermission')).toBe('当前账号没有「规则版本：复制合并、发布、归档」权限，不能发布或归档规则版本。')
    expect(t('adm.truth.reason.duplicate', { signature: '客户|R|C|P' })).toBe('已有相同签名的真值条目：客户|R|C|P')
  })

  it('没有请求语言、或语言不认识时按默认语言', () => {
    expect(translatorFor(undefined)('adm.ver.reason.publishPermission')).toBe(translatorFor('zh')('adm.ver.reason.publishPermission'))
    expect(translatorFor('fr-CA')('adm.ver.reason.publishPermission')).toBe(translatorFor('zh')('adm.ver.reason.publishPermission'))
    expect(translatorOf(undefined)('adm.ver.reason.publishPermission')).toContain('权限')
    expect(translatorOf({ i18n: { language: 'en' } })('adm.ver.reason.publishPermission')).toBe(
      'This account does not hold the “Rule versions: copy, merge, publish, archive” permission and cannot publish or archive rule versions.',
    )
    expect(translatorOf({})('adm.ver.reason.publishPermission')).toContain('权限')
  })

  // 带数量的词条（占位符叫 {n}）：经取词函数填数量时，数量是 1 且这种语言有单复数就取「键.one」，与 countText 是同一条规则。
  // 所以钩子、守卫、导出里 t('键', { n }) 的写法不必自己分辨单复数（清单第 148 节）
  it('带数量的词条：数量是 1 时英文、法文、德文取单数词条', () => {
    expect(translatorFor('en')('adm.maint.gracePeriod', { n: 1 })).toBe('grace period 1 day')
    expect(translatorFor('en')('adm.maint.gracePeriod', { n: 3 })).toBe('grace period 3 days')
    expect(translatorFor('fr')('adm.maint.gracePeriod', { n: 1 })).toBe('délai de grâce de 1 jour')
    expect(translatorFor('de')('adm.maint.gracePeriod', { n: 1 })).toBe('Schonfrist 1 Tag')
    // 数量写成字符串也一样；中文、日文、韩文的名词不随数量变
    expect(translatorFor('en')('regex.countSuffix', { n: '1' })).toBe('1 item')
    expect(translatorFor('zh')('adm.maint.gracePeriod', { n: 1 })).toBe('宽限期 1 天')
    expect(translatorFor('ja')('regex.countSuffix', { n: 1 })).toBe('1 件')
    // 参数里没有数量，或数量不是 1：取原词条
    expect(translatorFor('en')('adm.truth.reason.duplicate', { signature: 'S' })).toBe('An entry with the same signature already exists: S')
    expect(translatorFor('en')('regex.countSuffix', { n: 2 })).toBe('2 items')
    // 改成「叫法在前、数量在后」的句子照常填充
    expect(translatorFor('en')('adm.ver.gate.rateDrop', { baseline: 90, draft: 88, drop: 2, allowed: 0, lost: 1, changed: 0 })).toContain(
      '(percentage-point drop: 2; allowed at most: 0)',
    )
  })
})
