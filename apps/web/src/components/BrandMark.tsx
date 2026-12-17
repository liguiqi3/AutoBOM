import { useId } from 'react'

// 品牌标记（清单第 188 节）：钢青底色的圆角方块，三条长短递减的白线是 BOM 的行，线尾的圆点是匹配到的那颗料。
// 工作台侧栏、官网页头与页脚、登录页、后台导航与无权限页都画这一幅；浏览器标签页的图标（app/icon.svg）是同一幅画。
// 服务端组件与客户端组件里都能用（渐变的 id 按实例生成，同一页放几个也不会串）
export const BrandMark = ({ size = 30, className, title }: { size?: number; className?: string; title?: string }) => {
  const gradientId = `brand-gradient-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  return (
    <svg
      aria-hidden={title ? undefined : true}
      className={className}
      fill="none"
      height={size}
      role={title ? 'img' : undefined}
      viewBox="0 0 32 32"
      width={size}
    >
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id={gradientId} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#2563eb" />
          <stop offset="1" stopColor="#0891b2" />
        </linearGradient>
      </defs>
      <rect fill={`url(#${gradientId})`} height="32" rx="8" width="32" />
      <path d="M8.5 10.5h15M8.5 16h8M8.5 21.5h6" stroke="#fff" strokeLinecap="round" strokeWidth="3" />
      <circle cx="22.5" cy="16" fill="#fff" r="2.75" />
    </svg>
  )
}
