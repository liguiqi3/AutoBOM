import type { ComponentType } from 'react'

import MDXComponents from '@theme-original/MDXComponents'
import AppLink from '@site/src/components/AppLink'

// 让 <AppLink to="/dashboard" /> 在所有 Markdown / MDX 文档里直接可用，不必每篇都 import
export default {
  ...MDXComponents,
  AppLink: AppLink as ComponentType<{ to: string }>,
}
