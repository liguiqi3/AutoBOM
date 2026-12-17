import Link from 'next/link'

import { AppIcon } from '@/components/AppIcon'
import { type Solution, SOLUTION_POINTS } from '@/lib/content/solutions'
import { productHref } from '@/lib/site'
import { getT } from '@/i18n/server'

const points = Array.from({ length: SOLUTION_POINTS }, (_, index) => index + 1)

// 解决方案的卡片。首页用 teaser（图标、标题、概要），解决方案页用 full（再加痛点、做法与相关能力）
export const SolutionCard = async ({ solution, variant }: { solution: Solution; variant: 'teaser' | 'full' }) => {
  const { t } = await getT()
  const { id } = solution

  return (
    <article className={`sol-card ${variant}`}>
      <div className="sol-card-head">
        <span className="icon-tile">
          <AppIcon name={solution.icon} />
        </span>
        <h3>{t(`sol.${id}.title`)}</h3>
      </div>
      <p className="sol-summary">{t(`sol.${id}.summary`)}</p>
      {variant === 'full' && (
        <>
          <div className="sol-lists">
            <div>
              <h4>{t('site.sol.pains')}</h4>
              <ul className="sol-pains">
                {points.map((n) => (
                  <li key={n}>{t(`sol.${id}.p${n}`)}</li>
                ))}
              </ul>
            </div>
            <div>
              <h4>{t('site.sol.how')}</h4>
              <ul className="sol-how">
                {points.map((n) => (
                  <li key={n}>
                    <AppIcon name="check" />
                    {t(`sol.${id}.h${n}`)}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          {/* 相关能力按位置对应 features，点进去是产品页里的能力详情 */}
          <div className="sol-related">
            <span>{t('site.sol.related')}</span>
            <ul className="chips">
              {solution.features.map((slug, index) => (
                <li key={slug}>
                  <Link href={productHref(slug)}>{t(`sol.${id}.c${index + 1}`)}</Link>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </article>
  )
}
