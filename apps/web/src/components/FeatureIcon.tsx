// 特色说明用的线性图标：内联 SVG，随文字颜色取色，不引入额外图片资源
export type FeatureIconName = 'upload' | 'match' | 'review' | 'download' | 'layers' | 'table' | 'regex' | 'shield' | 'globe' | 'compare' | 'api' | 'database'

const paths: Record<FeatureIconName, React.ReactNode> = {
  upload: (
    <>
      <path d="M12 15V4m0 0 4 4m-4-4-4 4" />
      <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" />
    </>
  ),
  match: (
    <>
      <circle cx="5" cy="6" r="2.2" />
      <circle cx="5" cy="18" r="2.2" />
      <circle cx="19" cy="12" r="2.2" />
      <path d="M7 7.2l9.7 3.9M7 16.8l9.7-3.9" />
    </>
  ),
  review: (
    <>
      <rect height="16" rx="2" width="16" x="4" y="4" />
      <path d="M8 12.5l2.8 2.8L16.5 9" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11m0 0 4-4m-4 4-4-4" />
      <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3.5 3.5 8 12 12.5 20.5 8 12 3.5Z" />
      <path d="M3.5 12.5 12 17l8.5-4.5M3.5 16.5 12 21l8.5-4.5" />
    </>
  ),
  table: (
    <>
      <rect height="14" rx="1.5" width="18" x="3" y="5" />
      <path d="M3 10h18M9.5 10v9M15 10v9" />
    </>
  ),
  regex: (
    <>
      <path d="M8 6.5v11M3.3 9.3l9.4 5.4M3.3 14.7l9.4-5.4" />
      <circle cx="18.5" cy="17" fill="currentColor" r="1.8" stroke="none" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.5 5.5 6v6c0 4.2 2.8 6.9 6.5 8.5 3.7-1.6 6.5-4.3 6.5-8.5V6L12 3.5Z" />
      <path d="M9 12l2.2 2.2L15.5 10" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.8 3.2 2.8 13.8 0 17M12 3.5c-2.8 3.2-2.8 13.8 0 17" />
    </>
  ),
  compare: (
    <>
      <rect height="14" rx="2" width="7.5" x="3" y="5" />
      <rect height="14" rx="2" width="7.5" x="13.5" y="5" />
      <path d="M5 9h3.5M5 12h3.5M5 15h2M15.5 9h3.5M15.5 12h3.5M15.5 15h2M10.5 12h3" />
    </>
  ),
  api: (
    <>
      <path d="M8 4.5c-2 0-2.5 1-2.5 2.5v2c0 1.5-.7 2.5-2 3 1.3.5 2 1.5 2 3v2c0 1.5.5 2.5 2.5 2.5" />
      <path d="M16 4.5c2 0 2.5 1 2.5 2.5v2c0 1.5.7 2.5 2 3-1.3.5-2 1.5-2 3v2c0 1.5-.5 2.5-2.5 2.5" />
      <path d="M10 12h4" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="8" ry="3" />
      <path d="M4 5.5v6.5c0 1.7 3.6 3 8 3s8-1.3 8-3V5.5" />
      <path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
    </>
  ),
}

export const FeatureIcon = ({ name }: { name: FeatureIconName }) => (
  <svg aria-hidden="true" fill="none" height="20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24" width="20">
    {paths[name]}
  </svg>
)
