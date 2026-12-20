// BOM焊接的浏览器侧导出：纯函数与类型（不依赖 Node 与数据库）。
// 客户端组件只从这里引（架构守护 R5）；服务端的部分在 index.ts

export { boardRowsFromPcbdata, filterSolderRows, rowFullyDone, refsOfPcbdata, EMPTY_SOLDER_FILTER } from './services/rows'
export type { PcbdataLike, SolderBoardRow, SolderRowFilter } from './services/rows'
export type { SolderBoardDetail, BoardListItem } from './services/boards'
export { sanitizeDoneRefs, diffProgress } from './services/progress'
export type { ProgressMergeStats } from './services/progress'
// 查看器模板（services/viewerTemplate.ts）只在服务端的查看器路由里用，经 index.ts 导出；
// 不在这里再导出——它引入导入器包里的常量，一行再导出就把整包（连同 fs）拉进浏览器包，生产构建会报找不到模块
