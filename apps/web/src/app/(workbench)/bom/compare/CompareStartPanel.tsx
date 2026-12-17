'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { useLocale, useT } from '@/i18n/I18nProvider'
import { countText } from '@/i18n/dictionaries'
import { formatDateTime } from '@/lib/utils/datetime'
import { listVersionPairs, type ComparableBomOption } from '@/modules/bom/client'

// 对比页的起始面板（清单第 190 节）：还没选版本时，把三种对比摆在眼前，并把现成可对比的版本对列出来——
// 点一下就并排看差异，不用先在两个下拉里找。转换对比在这里选一份 BOM 就能打开；两个文件的对比切到上传页
export const CompareStartPanel = ({ boms, onCompare }: { boms: ComparableBomOption[]; onCompare: (base: string, target: string) => void }) => {
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  const [picked, setPicked] = useState('')
  const pairs = listVersionPairs(boms)
  const completed = boms.filter((item) => item.parseStatus === 'completed')

  const modes = [
    { key: 'versions', href: '', title: t('cmp.start.versions.title'), desc: t('cmp.start.versions.desc') },
    { key: 'conversion', href: '', title: t('cmp.start.conversion.title'), desc: t('cmp.start.conversion.desc') },
    { key: 'files', href: '/bom/compare?mode=files', title: t('cmp.start.files.title'), desc: t('cmp.start.files.desc') },
  ]

  return (
    <div className="cmp-start" data-testid="cmp-start">
      {/* 现成可对比的版本对放在最前面：点一下就看，比在两个下拉里找快 */}
      <section className="panel cmp-pairs" data-testid="cmp-start-pairs">
        <div className="rq-panel-head">
          <h3 style={{ margin: 0 }}>{t('cmp.start.pairs.title')}</h3>
        </div>
        <p className="muted" style={{ fontSize: 12, margin: '6px 0 10px' }}>{t('cmp.start.pairs.desc')}</p>
        {pairs.length === 0 ? (
          <p className="muted" style={{ margin: 0 }} data-testid="cmp-start-pairs-empty">
            {t('cmp.start.pairs.empty')}
          </p>
        ) : (
          <ul className="cmp-pair-list">
            {pairs.map((pair) => (
              <li className="cmp-pair-row" data-testid="cmp-start-pair" key={pair.key}>
                <span className="cmp-pair-path">
                  <span className="mono">{pair.base.versionLabel}</span>
                  <span aria-hidden="true" className="muted"> → </span>
                  <span className="mono">{pair.target.versionLabel}</span>
                  <span className="muted cmp-pair-meta">
                    {pair.target.customerName} · {t('cmp.start.pairs.newVersion')} {formatDateTime(pair.target.createdAt, locale)}
                  </span>
                </span>
                <button className="button sm primary" data-testid="cmp-start-pair-run" onClick={() => onCompare(pair.base.id, pair.target.id)} type="button">
                  {t('cmp.start.pairs.run')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <h3 className="cmp-start-title">{t('cmp.start.title')}</h3>
      <div className="cmp-start-grid">
        {modes.map((mode) => (
          <section className="card cmp-start-card" data-testid={`cmp-start-${mode.key}`} key={mode.key}>
            <h4>{mode.title}</h4>
            <p className="muted">{mode.desc}</p>
            {mode.key === 'files' && (
              <Link className="button sm" href={mode.href}>
                {t('cmp.start.files.open')} →
              </Link>
            )}
            {mode.key === 'conversion' && (
              <form
                className="cmp-start-pick"
                data-testid="cmp-start-conversion"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (picked) router.push(`/bom/${encodeURIComponent(picked)}/diff`)
                }}
              >
                <select aria-label={t('cmp.start.conversion.pick')} onChange={(event) => setPicked(event.target.value)} value={picked}>
                  <option value="">{t('cmp.start.conversion.pick')}</option>
                  {completed.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.versionLabel} · {item.customerName} · {countText(locale, 'cmp.optionRows', item.rowCount)}
                    </option>
                  ))}
                </select>
                <button className="button sm" disabled={!picked} type="submit">
                  {t('cmp.start.conversion.open')} →
                </button>
              </form>
            )}
            {mode.key === 'versions' && <span className="muted cmp-start-hint">{t('cmp.start.versions.hint')}</span>}
          </section>
        ))}
      </div>
    </div>
  )
}
