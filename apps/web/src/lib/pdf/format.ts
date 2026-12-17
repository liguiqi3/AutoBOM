// 导出文件里的数字与日期：按导出语言排。千分位、小数点与日期的写法跟着语言走（同一份报价单，
// 中文是 1,234.50 与 2026/12/12，德文是 1.234,50 与 12.12.2026）。格式器的构造比取词贵，按语言缓存
type DigitOptions = { minDigits?: number; maxDigits?: number }

const amountFormatters = new Map<string, Intl.NumberFormat>()

// 金额与数量：默认保留两位小数；单价很小（0.0125 这种）时可以多留几位
export const pdfAmount = (value: number | null | undefined, locale: string, options: DigitOptions = {}): string => {
  if (value === null || value === undefined || !Number.isFinite(value)) return ''
  const minDigits = options.minDigits ?? 2
  const maxDigits = Math.max(options.maxDigits ?? 2, minDigits)
  const key = `${locale}|${minDigits}|${maxDigits}`
  let formatter = amountFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { minimumFractionDigits: minDigits, maximumFractionDigits: maxDigits })
    amountFormatters.set(key, formatter)
  }
  return formatter.format(value)
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>()

// 纯日期（'YYYY-MM-DD'）按语言写；空值或不认识的写法原样交回，由调用方决定怎么显示
export const pdfDay = (day: string | null | undefined, locale: string): string => {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return day ?? ''
  const date = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return day
  let formatter = dayFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' })
    dayFormatters.set(locale, formatter)
  }
  return formatter.format(date)
}
