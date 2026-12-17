import type { ComponentProps, ComponentType } from 'react'

import MDXComponents from '@theme-original/MDXComponents'
import AppLink from '@site/src/components/AppLink'

// 表格外面包一层可以横向滚动的容器：列多的表在自己里面横向滚，不撑宽页面，也不压到两侧的目录。
// 比正文列窄的表由样式表负责撑满列宽（custom.css 的 .table-wrap）。
const ScrollTable = (props: ComponentProps<'table'>) => (
  <div className="table-wrap">
    <table {...props} />
  </div>
)

// 让 <AppLink to="/dashboard" /> 在所有 Markdown / MDX 文档里直接可用，不必每篇都 import
export default {
  ...MDXComponents,
  AppLink: AppLink as ComponentType<{ to: string }>,
  table: ScrollTable,
}
