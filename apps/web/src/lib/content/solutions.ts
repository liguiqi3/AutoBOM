// 官网「解决方案」的内容骨架：场景、首页引用的场景、对比表的行。
// 文案全部走词典：标题 sol.<id>.title、概要 sol.<id>.summary、痛点 sol.<id>.p<n>、做法 sol.<id>.h<n>（各三条）；
// 相关能力 sol.<id>.c<n> 按位置对应 features 里的能力，链接到各自的能力详情页；
// 对比表 site.sol.compare.r<n>（维度）、.m（手工比对）、.a（AutoBOM），词典键按位置取。
// 新增场景时同步在词典里补齐对应键（中、英两份，其余语言回退英文），缺键由 siteContent.test.ts 守住

import { findFeature } from './features'

// 只列 AppIcon 里已有的名字（这里不能引用组件，lib 不依赖组件层）
export type SolutionIcon = 'layers' | 'target' | 'rules' | 'audit' | 'lock'

export type Solution = {
  id: string
  icon: SolutionIcon
  // 相关的能力详情页（产品页里的条目）：卡片底部的链接按这个顺序列出，词典键 c1、c2… 与之一一对应
  features: readonly string[]
}

export const solutions: readonly Solution[] = [
  { id: 'quoting', icon: 'layers', features: ['bom-import', 'matching', 'review'] },
  { id: 'standardization', icon: 'target', features: ['matching', 'truth-tables', 'regex'] },
  { id: 'rules', icon: 'rules', features: ['rule-versions', 'regex'] },
  { id: 'audit', icon: 'audit', features: ['access', 'export'] },
  { id: 'intranet', icon: 'lock', features: ['access', 'review', 'i18n'] },
]

// 每个场景的痛点、做法与相关能力各三条，词典键按 1–3 取
export const SOLUTION_POINTS = 3

// 首页只带三个场景做入口，完整的在 /solutions
export const homeSolutions: readonly Solution[] = ['quoting', 'standardization', 'intranet'].map((id) => {
  const solution = solutions.find((item) => item.id === id)
  if (!solution) throw new Error(`首页引用的场景不存在：${id}`)
  return solution
})

// 对比表的六个维度
export const compareRows = ['input', 'process', 'rules', 'trace', 'collaboration', 'deployment'] as const

export const findSolution = (id: string) => solutions.find((solution) => solution.id === id)

// 场景引用的能力必须是产品页里真实存在的条目（链接不能指向 404）
export const assertSolutionFeatures = () => {
  for (const solution of solutions) {
    for (const slug of solution.features) {
      if (!findFeature(slug)) throw new Error(`场景 ${solution.id} 引用了不存在的能力：${slug}`)
    }
  }
}
