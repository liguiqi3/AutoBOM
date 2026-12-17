import { DEFAULT_LOCALE, isLocale, type Locale } from './config'
import { dictionaries, PLURAL_LOCALES, translate } from './dictionaries'

// 取词函数：按 key 取出模板，{name} 占位用 params 填充
export type Translator = (key: string, params?: Record<string, string | number>) => string

const fill = (template: string, params?: Record<string, string | number>) =>
  params ? Object.entries(params).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), template) : template

// 按语言取词；不是支持的语言时按默认语言（中文）。
// 带数量的词条（数量的占位符一律叫 {n}）：数量是 1 且这种语言有单复数时取「键.one」，与 countText 是同一条规则，
// 所以经取词函数填数量的调用处（t('键', { n })）不必自己分辨单复数
export const translatorFor = (language?: string | null): Translator => {
  const locale: Locale = isLocale(language) ? language : DEFAULT_LOCALE
  return (key, params) => {
    const singular = params?.n !== undefined && Number(params.n) === 1 && PLURAL_LOCALES.includes(locale) ? dictionaries[locale][`${key}.one`] : undefined
    return fill(singular ?? translate(locale, key), params)
  }
}

// 把请求或组件里拿到的语言代码换成本应用的界面语言：不是六种之一（或没有）时按默认语言（中文）。
// 后台组件用它代替「不是英文就按中文」的写法：后台自己也是六种语言，日、法、德、韩不能被折成中英两种
export const localeOf = (language?: string | null): Locale => (isLocale(language) ? language : DEFAULT_LOCALE)

// 集合钩子与访问控制里，给操作人看的拒绝原因用它取词。
// Payload 的请求上下文带着后台界面的语言：后台里的表单保存、行内编辑、删除确认走的是 Payload 自己的 REST，
// 语言来自 cookie payload-lng，不经过应用路由那一层「按语言查表」（apiMessages）。
// 本地调用（导入、Worker、脚本）没有请求语言，按默认语言取词
export const translatorOf = (req?: { i18n?: { language?: string } | null } | null): Translator => translatorFor(req?.i18n?.language)
