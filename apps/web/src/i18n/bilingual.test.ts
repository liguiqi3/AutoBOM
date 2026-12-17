import { describe, expect, it } from 'vitest'

import type { Locale } from './config'
import { translateOr } from './bilingual'
import { LOCALES } from './config'

// 模块里只带中英两种文字的取值（数据目录、枚举叫法、预设名称）进词典后的取词：词典里有就按语言取，没有就退回模块自带的叫法
const locales = LOCALES as readonly Locale[]

describe('translateOr：词典里没有的键退回模块自带的中英叫法', () => {
  it('词典里有的键按界面语言取，不看模块自带的叫法', () => {
    for (const locale of locales) {
      expect(translateOr(locale, 'ed.previewFailed', '模块里的中文', 'Module English')).toBe(translateOr(locale, 'ed.previewFailed', '别的中文', 'Other English'))
    }
    expect(translateOr('zh', 'ed.previewFailed', '模块里的中文', 'Module English')).toBe('预览失败')
    expect(translateOr('en', 'ed.previewFailed', '模块里的中文', 'Module English')).toBe('Preview failed')
  })

  it('词典里没有的键：中文界面给模块的中文叫法，其余语言给模块的英文叫法', () => {
    for (const locale of locales) {
      expect(translateOr(locale, 'no.such.key', '模块里的中文', 'Module English'), locale).toBe(locale === 'zh' ? '模块里的中文' : 'Module English')
    }
  })

  it('退回的是叫法本身，不是键名', () => {
    for (const locale of locales) expect(translateOr(locale, 'no.such.key', '模块里的中文', 'Module English')).not.toContain('no.such.key')
  })
})
