import { describe, expect, it } from 'vitest'

import { translate } from '@/i18n/dictionaries'

import { featureCategories, features, findFeature } from './features'

// 特色说明的骨架与文案分开维护：这里守住「每项特色的每个键在中、英词典里都存在」。
// 缺键时页面不会报错，只会把键名原样显示出来
describe('特色说明词典完整性', () => {
  const textKeys = (slug: string) =>
    [`${slug}.title`, `${slug}.summary`, ...['s1', 's2', 's3'].flatMap((section) => [`${slug}.${section}.title`, `${slug}.${section}.text`])]

  it.each(['zh', 'en'] as const)('%s 词典包含全部特色的标题、概要与三个章节', (locale) => {
    for (const feature of features) {
      for (const key of textKeys(feature.slug)) {
        const full = `feat.${key}`
        expect(translate(locale, full), `${locale} 缺少 ${full}`).not.toBe(full)
      }
    }
  })

  it('每项特色恰好三个章节，slug 不重复且可按 slug 查到', () => {
    const slugs = features.map((feature) => feature.slug)
    expect(new Set(slugs).size).toBe(slugs.length)
    for (const feature of features) {
      expect(feature.sections).toHaveLength(3)
      expect(findFeature(feature.slug)).toBe(feature)
    }
  })

  it('分组名与各特色的入口文案都在词典里', () => {
    for (const category of featureCategories) {
      const key = `feat.category.${category}`
      expect(translate('zh', key), key).not.toBe(key)
    }
    for (const feature of features) {
      const labelKey = feature.entry?.labelKey
      if (!labelKey) continue
      expect(translate('zh', labelKey), labelKey).not.toBe(labelKey)
    }
  })
})
