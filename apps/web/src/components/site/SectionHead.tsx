import type { ReactNode } from 'react'

// 子页面顶部的一段：眉题、标题、导语，右侧放两三个数字（窄屏时落到导语下面）
export const PageHero = ({
  aside,
  eyebrow,
  lead,
  stats,
  title,
}: {
  aside?: ReactNode
  eyebrow: string
  lead: string
  stats?: ReadonlyArray<readonly [value: string, label: string]>
  title: string
}) => (
  <section className="page-hero">
    <div className="wrap page-hero-inner">
      <div className="page-hero-copy">
        <span className="eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        <p className="lead">{lead}</p>
        {aside}
      </div>
      {stats && stats.length > 0 && (
        <dl className="page-hero-stats">
          {stats.map(([value, label]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="mono-num">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  </section>
)

// 每一节开头的眉题、标题与说明；children 放这一节标题右侧的链接之类的附加内容
export const SectionHead = ({
  children,
  desc,
  eyebrow,
  title,
}: {
  children?: ReactNode
  desc?: string
  eyebrow: string
  title: string
}) => (
  <div className="section-head">
    <div>
      <span className="eyebrow">{eyebrow}</span>
      <h2>{title}</h2>
      {desc && <p>{desc}</p>}
    </div>
    {children}
  </div>
)
