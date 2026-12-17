// i18n 语言配置：覆盖典型工业国家/地区的六种语言。
// locale 由 cookie `autobom-locale` 持久化，服务端组件经 getT()、客户端经 useT() 取词。
export const LOCALES = ['zh', 'en', 'ja', 'fr', 'de', 'ko'] as const

export type Locale = (typeof LOCALES)[number]

export type LocaleMeta = { code: Locale; label: string; htmlLang: string }

export const LOCALE_META: Record<Locale, LocaleMeta> = {
  zh: { code: 'zh', label: '中文', htmlLang: 'zh-CN' },
  en: { code: 'en', label: 'English', htmlLang: 'en' },
  ja: { code: 'ja', label: '日本語', htmlLang: 'ja' },
  fr: { code: 'fr', label: 'Français', htmlLang: 'fr' },
  de: { code: 'de', label: 'Deutsch', htmlLang: 'de' },
  ko: { code: 'ko', label: '한국어', htmlLang: 'ko' },
}

export const DEFAULT_LOCALE: Locale = 'zh'
export const LOCALE_COOKIE = 'autobom-locale'
// Payload 后台自己的界面语言 cookie。后台与工作台是同样的六种语言、共用同一个选择：工作台切换语言时两个 cookie 写成同一个值，
// 在后台里切换语言时 Payload 只写这一个，所以取词以它为准（见 i18n/server.ts 的 getLocale）
export const PAYLOAD_ADMIN_LOCALE_COOKIE = 'payload-lng'
// 官网的语言切换器列哪些语言。官网的文字（词典的 site.*）现在六种语言都有，所以与工作台一样列全部六种；
// 以后要收窄（比如某种语言的官网文字还没译完），只改这一处。切换器里列出的每种语言都得有译文，由 siteContent.test.ts 守住
export const SITE_LOCALES: readonly Locale[] = LOCALES

export const isLocale = (value: unknown): value is Locale =>
  typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
