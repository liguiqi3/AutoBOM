import { NotFoundPanel } from '@/components/NotFoundPanel'

// BOM、匹配运行、任务与物料详情页的记录不存在或无权访问时显示。
// 详情页不设加载骨架（骨架只挂在列表路由上），所以 notFound() 能返回真实的 HTTP 404
export default function WorkbenchNotFound() {
  return <NotFoundPanel scope="workbench" />
}
