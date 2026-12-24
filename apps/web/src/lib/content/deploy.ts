// 官网「部署与支持」的内容骨架：部署方式、环境要求、安全要点、支持渠道、常见问题与路线图。
// 文案全部走词典（site.deploy.*、site.roadmap.*）：条目的标题 <前缀>.<id>.t、说明 .d；命令片段不进词典（各语言相同）。
// 路线图按平台蓝图（docs/platform-blueprint.md 第 5 节）的阶段列出，每个阶段做完后在状态里改一处即可。
// 缺键由 siteContent.test.ts 守住

import { DOCS_LINKS } from '@/lib/content/docsLinks'
import { REPO_URL, repoFile } from '@/lib/site'

// 只列 AppIcon 里已有的名字（这里不能引用组件，lib 不依赖组件层）
type DeployIcon = 'console' | 'archive' | 'file'
export type DeployWay = 'local' | 'compose' | 'bare'

export const deployWays: ReadonlyArray<{ id: DeployWay; icon: DeployIcon; code: readonly string[] }> = [
  {
    id: 'local',
    icon: 'console',
    code: ['docker compose up -d', 'pnpm migrate', 'pnpm seed:dev', 'pnpm dev'],
  },
  {
    id: 'compose',
    icon: 'archive',
    // 与 apps/docs/docs/deploy/production.md 的启动步骤一致（镜像由 --build 现场构建）
    code: ['cp .env.production.example .env.production', 'docker compose -f docker-compose.prod.yml \\', '  --env-file .env.production up -d --build'],
  },
  {
    id: 'bare',
    icon: 'file',
    code: ['pnpm install --frozen-lockfile', 'pnpm build:all', 'pnpm migrate', 'pnpm start'],
  },
]

export const requirements: ReadonlyArray<{ id: string; icon: 'dashboard' | 'console' | 'database' | 'archive' }> = [
  { id: 'docker', icon: 'dashboard' },
  { id: 'node', icon: 'console' },
  { id: 'services', icon: 'database' },
  { id: 'storage', icon: 'archive' },
]

export const securityPoints: ReadonlyArray<{ id: string; icon: 'roles' | 'users' | 'audit' | 'lock' | 'layers' | 'dashboard' }> = [
  { id: 'permissions', icon: 'roles' },
  { id: 'scope', icon: 'users' },
  { id: 'audit', icon: 'audit' },
  { id: 'origin', icon: 'lock' },
  { id: 'backup', icon: 'layers' },
  { id: 'health', icon: 'dashboard' },
]

// 支持渠道：标签与地址都和页脚一致
export const supportChannels: ReadonlyArray<{ id: string; labelKey: string; href: string; icon: 'file' | 'external' | 'console' | 'lock' }> = [
  { id: 'docs', labelKey: 'site.footer.docs', href: DOCS_LINKS.home, icon: 'file' },
  { id: 'issues', labelKey: 'site.footer.issues', href: `${REPO_URL}/issues`, icon: 'external' },
  { id: 'contribute', labelKey: 'site.footer.contribute', href: DOCS_LINKS.contribute, icon: 'console' },
  { id: 'security', labelKey: 'site.footer.security', href: repoFile('SECURITY.md'), icon: 'lock' },
]

export type RoadmapStatus = 'done' | 'active' | 'planned'

export const roadmapStatuses: readonly RoadmapStatus[] = ['done', 'active', 'planned']

// 平台蓝图阶段 1–8 与阶段 9 第一轮已全部交付上线（v0.28.0）
export const roadmap: ReadonlyArray<{ id: string; status: RoadmapStatus }> = [
  { id: 'base', status: 'done' },
  { id: 'admin', status: 'done' },
  { id: 'queue', status: 'done' },
  { id: 'notify', status: 'done' },
  { id: 'workbench', status: 'done' },
  { id: 'cost', status: 'done' },
  { id: 'comments', status: 'done' },
  { id: 'engine', status: 'done' },
  { id: 'project', status: 'done' },
  { id: 'jobs', status: 'done' },
  { id: 'master', status: 'done' },
  { id: 'open', status: 'done' },
]

export const faq: readonly string[] = ['license', 'data', 'formats', 'languages', 'upgrade', 'own-data']

export const roadmapOf = (status: RoadmapStatus) => roadmap.filter((item) => item.status === status)
