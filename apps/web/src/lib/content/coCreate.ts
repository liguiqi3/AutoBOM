// 官网首页「一起共建」一节的内容骨架：四张入口卡（反馈、贡献、接入、路线）。文案走词典（site.co.*）：
// 条目的标题 site.co.c.<id>.t、说明 .d、按钮 .a；缺键由 siteContent.test.ts 守住
import { docsHref, REPO_URL, repoFile } from '@/lib/site'

// 只列 AppIcon 里已有的名字（这里不能引用组件，lib 不依赖组件层）
export type CoCreateCard = {
  id: 'feedback' | 'contribute' | 'integrate' | 'roadmap'
  icon: 'users' | 'layers' | 'console' | 'target'
  href: string
  // internal：应用自己的页面（用 Link）；docs：文档站是静态站点，用普通 a 标签；external：站外，新标签页打开
  target: 'internal' | 'docs' | 'external'
}

export const coCreateCards: readonly CoCreateCard[] = [
  // 仓库配了 Issue 模板：/issues/new/choose 是模板选择页
  { id: 'feedback', icon: 'users', href: `${REPO_URL}/issues/new/choose`, target: 'external' },
  { id: 'contribute', icon: 'layers', href: repoFile('CONTRIBUTING.md'), target: 'external' },
  { id: 'integrate', icon: 'console', href: docsHref('api/open-api'), target: 'docs' },
  { id: 'roadmap', icon: 'target', href: '/deploy#roadmap', target: 'internal' },
]
