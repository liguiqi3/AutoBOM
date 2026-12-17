import type { Locale } from './config'
import { translate } from './dictionaries'

// 模块里只带中英两种文字的取值（数据目录、枚举叫法、预设名称）进词典后的取词。
// 词典里有这个键就按界面语言取；没有（目录后来加了项、词典还没补）就退回模块自带的中文或英文，
// 免得界面上直接露出键名
export const translateOr = (locale: Locale, key: string, zh: string, en: string): string => {
  const text = translate(locale, key)
  return text === key ? (locale === 'zh' ? zh : en) : text
}
