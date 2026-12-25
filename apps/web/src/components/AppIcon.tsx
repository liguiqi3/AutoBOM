import type { ReactNode, SVGProps } from 'react'

// 应用内通用的线性图标（24 视窗、描边 1.75、圆角端点）。导航、官网与帮助入口共用同一套，
// 不引入图标库依赖；新增图标时在 icons 里按同样规格补一项
export type AppIconName =
  | 'archive'
  | 'api'
  | 'audit'
  | 'bell'
  | 'check'
  | 'chevron-down'
  | 'close'
  | 'compare'
  | 'console'
  | 'dashboard'
  | 'database'
  | 'download'
  | 'external'
  | 'file'
  | 'globe'
  | 'import-jobs'
  | 'layers'
  | 'lock'
  | 'menu'
  | 'moon'
  | 'panel-collapse'
  | 'panel-expand'
  | 'quote'
  | 'monitor'
  | 'smartphone'
  | 'regex'
  | 'roles'
  | 'rules'
  | 'sun'
  | 'table'
  | 'target'
  | 'upload'
  | 'users'

// 每个图标是一段 SVG 片段的 JSX，统一继承 currentColor
const icons: Record<AppIconName, ReactNode> = {
  archive: (
    <>
      <rect height="4" rx="1" width="18" x="3" y="4" />
      <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </>
  ),
  audit: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4v4.3h4.3" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z" />
      <path d="M10 20.5a2 2 0 0 0 4 0" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  console: (
    <>
      <rect height="18" rx="2.5" width="18" x="3" y="3" />
      <path d="M3 9h18" />
      <path d="M9 9v12" />
    </>
  ),
  dashboard: (
    <>
      <rect height="9" rx="1.8" width="7" x="3" y="3" />
      <rect height="5" rx="1.8" width="7" x="14" y="3" />
      <rect height="9" rx="1.8" width="7" x="14" y="12" />
      <rect height="5" rx="1.8" width="7" x="3" y="16" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="8" ry="3" />
      <path d="M4 5.5v6.5c0 1.7 3.6 3 8 3s8-1.3 8-3V5.5" />
      <path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11" />
      <path d="m7 10.5 5 5 5-5" />
      <path d="M4 16.5V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2.5" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6" />
      <path d="M20 4 11 13" />
      <path d="M18 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5" />
    </>
  ),
  file: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17" />
      <path d="M12 3.5c2.6 2.9 2.6 14.1 0 17" />
      <path d="M12 3.5c-2.6 2.9-2.6 14.1 0 17" />
    </>
  ),
  'import-jobs': (
    <>
      <path d="M4 6h9" />
      <path d="M4 12h9" />
      <path d="M4 18h9" />
      <path d="m15 13 2.2 2.2L21 11" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3 9 5-9 5-9-5z" />
      <path d="m3 13.5 9 5 9-5" />
    </>
  ),
  lock: (
    <>
      <rect height="11" rx="2" width="14" x="5" y="10" />
      <path d="M8 10V7.5a4 4 0 0 1 8 0V10" />
    </>
  ),
  regex: (
    <>
      <path d="M15.5 4H20l-7 16H8.5z" />
      <path d="M6 7.5v9" />
      <path d="m2.1 9.75 7.8 4.5" />
      <path d="m9.9 9.75-7.8 4.5" />
    </>
  ),
  roles: (
    <>
      <path d="M12 3 5 6v5.2c0 4.5 3 8.1 7 9.8 4-1.7 7-5.3 7-9.8V6z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  rules: (
    <>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M3.5 20c.6-3.6 3.3-6 6.5-6 1.2 0 2.3.3 3.3.8" />
      <path d="M17.5 14.5v6" />
      <path d="m14.7 17.5 5.6 0" />
    </>
  ),
  table: (
    <>
      <rect height="16" rx="2" width="18" x="3" y="4" />
      <path d="M3 10h18" />
      <path d="M9.5 10v10" />
      <path d="M14.5 10v10" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.2" />
      <circle cx="12" cy="12" r=".7" fill="currentColor" />
    </>
  ),
  // 报价单：一张底边带锯齿的票据，两条明细线
  quote: (
    <>
      <path d="M6 3.5h12V20l-3-2-3 2-3-2-3 2z" />
      <path d="M9 8.5h6" />
      <path d="M9 12.5h4" />
    </>
  ),
  upload: (
    <>
      <path d="M12 15.5V4" />
      <path d="m7 8.5 5-5 5 5" />
      <path d="M4 15.5V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3.5" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.6-3.6 3.3-6 6.5-6s5.9 2.4 6.5 6" />
      <path d="M15.5 4.8a3.5 3.5 0 0 1 0 6.4" />
      <path d="M17.8 14.4c1.9.7 3.2 2.3 3.6 5.6" />
    </>
  ),
  // BOM 对比：左右两栏并排，右栏多出一条（换了的那一行）
  compare: (
    <>
      <rect height="14" rx="2" width="7.5" x="3" y="5" />
      <rect height="14" rx="2" width="7.5" x="13.5" y="5" />
      <path d="M5 9h3.5M5 12h3.5M5 15h2M15.5 9h3.5M15.5 12h3.5M15.5 15h2" />
      <path d="M10.5 12h3" />
    </>
  ),
  // 侧栏：菜单按钮、收起与展开、关闭（清单第 190 节）
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  'panel-collapse': (
    <>
      <rect height="15" rx="2" width="18" x="3" y="4.5" />
      <path d="M9.5 4.5v15" />
      <path d="m16 9.5-2.5 2.5 2.5 2.5" />
    </>
  ),
  'panel-expand': (
    <>
      <rect height="15" rx="2" width="18" x="3" y="4.5" />
      <path d="M9.5 4.5v15" />
      <path d="m14.5 9.5 2.5 2.5-2.5 2.5" />
    </>
  ),
  // 主题切换：浅色下显示太阳（点它切到深色），深色下显示月亮——与文档站的图标同一个口径
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2.5M12 19v2.5M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2.5 12H5M19 12h2.5M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
    </>
  ),
  moon: <path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a7 7 0 0 0 10.7 10.7z" />,
  // 设备（发版计划：桌面客户端与移动端）
  monitor: (
    <>
      <rect height="12" rx="2" width="18" x="3" y="4" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  smartphone: (
    <>
      <rect height="19" rx="2" width="10" x="7" y="2.5" />
      <path d="M11 18.5h2" />
    </>
  ),
  // 开放接口：一对花括号中间一条连线（系统之间对接）
  api: (
    <>
      <path d="M8 4.5c-2 0-2.5 1-2.5 2.5v2c0 1.5-.7 2.5-2 3 1.3.5 2 1.5 2 3v2c0 1.5.5 2.5 2.5 2.5" />
      <path d="M16 4.5c2 0 2.5 1 2.5 2.5v2c0 1.5.7 2.5 2 3-1.3.5-2 1.5-2 3v2c0 1.5-.5 2.5-2.5 2.5" />
      <path d="M10 12h4" />
    </>
  ),
}

export const AppIcon = ({ name, ...rest }: { name: AppIconName } & SVGProps<SVGSVGElement>) => (
  <svg
    aria-hidden="true"
    fill="none"
    height="24"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="1.75"
    viewBox="0 0 24 24"
    width="24"
    {...rest}
  >
    {icons[name]}
  </svg>
)
