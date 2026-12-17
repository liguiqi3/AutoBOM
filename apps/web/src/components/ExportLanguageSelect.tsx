'use client'

import { LOCALES, LOCALE_META } from '@/i18n/config'
import { useLocale, useT } from '@/i18n/I18nProvider'

// 导出语言的选择：第一项「跟随界面」不带语言（服务端取此刻的界面语言），其余是显式指定的一种。
// 各种语言用它自己的名字写（中文、English、日本語…），哪种界面下都认得出。值是语言代码，空串表示跟随界面
export const ExportLanguageSelect = ({
  value,
  onChange,
  disabled,
  testId,
}: {
  value: string
  onChange: (locale: string) => void
  disabled?: boolean
  testId?: string
}) => {
  const t = useT()
  const locale = useLocale()
  return (
    <select
      aria-label={t('export.language')}
      className="et-inline-select"
      data-testid={testId}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      title={t('export.languageHint')}
      value={value}
    >
      <option value="">{t('export.followUi').replace('{language}', LOCALE_META[locale].label)}</option>
      {LOCALES.map((code) => (
        <option key={code} value={code}>
          {LOCALE_META[code].label}
        </option>
      ))}
    </select>
  )
}
