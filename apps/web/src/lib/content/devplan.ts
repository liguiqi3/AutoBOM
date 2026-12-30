// 官网「发版计划」页的内容骨架：后续计划（Web 下一迭代、Android APP、Windows 桌面客户端）与已发布的版本里程碑。
// 文案全部走词典（site.devplan.*）：条目的标题 <前缀>.<id>.t、说明 .d，规划项的要点 .p1–.p3。
// 已发布版本的版本号链接到公开仓库对应的 Release 标签（REPO_URL/releases/tag/<版本号>）；缺键与链接由 siteContent.test.ts 守住
import { REPO_URL } from '@/lib/site'

export type DevplanStatus = 'released' | 'planned' | 'todo'
export type DevplanKind = 'web' | 'android' | 'windows'

export type DevplanEntry = {
  id: string
  status: DevplanStatus
  kind: DevplanKind
  // 已发布版本的版本号（与公开仓库的 Release 标签同名）与发布日期（YYYY-MM-DD）
  version?: string
  date?: string
  // 进行中项目的仓库、下载页与安装包（规划项不填）
  repoUrl?: string
  downloadsUrl?: string
  // 只用于 todo 项：说明为什么现在不做、什么时候再做
  noteKey?: string
}

export const KIND_LABELS: Record<DevplanKind, string> = {
  web: 'Web',
  android: 'Android',
  windows: 'Windows',
}

// 维护人 2026-12-29 的规划：Windows 桌面客户端优先（已开工），Android APP 搁置为 TODO（只在网页端与客户端功能完备、运行稳定后再考虑）
export const WINDOWS_REPO_URL = `${REPO_URL}-Windows`
// 客户端安装包的下载目录（官网静态资源目录下的 windows/，由 Setup.exe 与「客户端下载」页挂出）
export const WINDOWS_DOWNLOADS_URL = '/assets/autobom/windows/'

// 正在推进的项目：Windows 桌面客户端（PySide6 / Qt 技术栈，离线本地模式，免安装包 + Setup.exe 向导安装）
export const inProgressEntries: readonly DevplanEntry[] = [
  { id: 'windows', status: 'planned', kind: 'windows', repoUrl: WINDOWS_REPO_URL, downloadsUrl: WINDOWS_DOWNLOADS_URL },
]

// 规划中的项目：只做规划，尚未开始开发；经维护人确认后按迭代推进
export const plannedEntries: readonly DevplanEntry[] = [
  { id: 'web_next', status: 'planned', kind: 'web' },
]

// TODO（搁置）：Android APP，等网页端与 Windows 客户端功能完备、运行稳定后再考虑
export const todoEntries: readonly DevplanEntry[] = [
  { id: 'android', status: 'todo', kind: 'android', noteKey: 'site.devplan.android.todo' },
]

// 已发布的版本里程碑（按时间倒序，节选主要版本而不是全部补丁）
export const releasedEntries: readonly DevplanEntry[] = [
  { id: 'v2_40', status: 'released', kind: 'web', version: 'v2.40.0', date: '2026-12-30' },
  { id: 'v2_39', status: 'released', kind: 'web', version: 'v2.39.0', date: '2026-12-30' },
  { id: 'v2_38', status: 'released', kind: 'web', version: 'v2.38.0', date: '2026-12-29' },
  { id: 'v2_36', status: 'released', kind: 'web', version: 'v2.36.1', date: '2026-12-25' },
  { id: 'v2_35', status: 'released', kind: 'web', version: 'v2.35.0', date: '2026-12-25' },
  { id: 'v2_34', status: 'released', kind: 'web', version: 'v2.34.0', date: '2026-12-24' },
  { id: 'v2_33', status: 'released', kind: 'web', version: 'v2.33.0', date: '2026-12-24' },
  { id: 'v2_32', status: 'released', kind: 'web', version: 'v2.32.0', date: '2026-12-23' },
  { id: 'v2_30', status: 'released', kind: 'web', version: 'v2.30.0', date: '2026-12-21' },
  { id: 'v2_28', status: 'released', kind: 'web', version: 'v2.28.0', date: '2026-12-21' },
  { id: 'v2_27', status: 'released', kind: 'web', version: 'v2.27.0', date: '2026-12-21' },
  { id: 'v2_25', status: 'released', kind: 'web', version: 'v2.25.0', date: '2026-12-20' },
  { id: 'v2_20', status: 'released', kind: 'web', version: 'v2.20.0', date: '2026-12-18' },
  { id: 'v2_6', status: 'released', kind: 'web', version: 'v2.6.0', date: '2026-12-13' },
  { id: 'v2_0', status: 'released', kind: 'web', version: 'v2.0.0', date: '2026-12-08' },
  { id: 'v1_0', status: 'released', kind: 'web', version: 'v1.0.0', date: '2026-12-06' },
]

export const releaseTagUrl = (version: string): string => `${REPO_URL}/releases/tag/${version}`

export const releasesUrl = `${REPO_URL}/releases`
