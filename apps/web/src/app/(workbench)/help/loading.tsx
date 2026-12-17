import { PageSkeleton } from '@/components/PageSkeleton'

// 列表页的加载骨架。详情页不设骨架：工作台原先在路由组上统一挂了 loading，页面因此流式渲染，
// 详情页的 404 发生在骨架刷出之后，状态码只能是 200
export default function Loading() {
  return <PageSkeleton variant="table" />
}
