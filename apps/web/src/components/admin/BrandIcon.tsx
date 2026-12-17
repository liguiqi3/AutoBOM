import React from 'react'

// Payload 后台导航顶部的品牌图标：与工作台侧栏的「AB」标志块同一个造型（钢青底色 + 白色字标）
export const BrandIcon = () => (
  <svg aria-hidden="true" fill="none" height="30" viewBox="0 0 32 32" width="30">
    <rect fill="var(--brand, #2563eb)" height="32" rx="7" width="32" />
    <path d="M0 23.5h32v1.5H0z" fill="#fff" opacity="0.18" />
    <text
      dominantBaseline="central"
      fill="#fff"
      fontFamily="-apple-system, 'Segoe UI', Roboto, sans-serif"
      fontSize="13"
      fontWeight="700"
      letterSpacing="0.2"
      textAnchor="middle"
      x="16"
      y="17"
    >
      AB
    </text>
  </svg>
)
