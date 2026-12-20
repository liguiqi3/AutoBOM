// 工序类别的归一：把工作簿「安装方式」一列（第二页）的各种写法归成六种工序类别。
// 取值词表（PRD R2 对着工作簿核过）：贴片、机插、径向插件、轴向插件、其它、铆钉六种。
// 加工费用代码里工序那一段是英文代码（SMT-0603 这类），代码读法：
//   - SMT = 贴片、MI = 机插（Machine Insertion）、RI = 径向插件（Radial Insertion）、AI = 轴向插件（Axial Insertion）；
//   - NA 归「其它」——NA 的语义是「没有专门的安装方式」（Not Applicable）；
//     铆钉认中文词与 RIVET。工作簿里的真实代码写法只在工作簿第二页里（私有数据包，仓库里没有），
//     NA 的归法是推断，等真实工作簿核对后如需调整只改这里的表。
import type { ProcessCategory, ProcessCategoryOrUnknown } from './types'

// 英文代码 → 工序类别；键统一大写、去空白之后比对
const CODES: Record<string, ProcessCategory> = {
  SMT: 'smt',
  MI: 'mi',
  RI: 'ri',
  AI: 'ai',
  NA: 'other',
  RIVET: 'rivet',
  NAIL: 'rivet',
  OTHER: 'other',
  OT: 'other',
}

// 中文词 → 工序类别；工作簿里的取值就是这六个词，整格比对（去空白后）
const WORDS: Record<string, ProcessCategory> = {
  贴片: 'smt',
  贴装: 'smt',
  机插: 'mi',
  径向插件: 'ri',
  径向: 'ri',
  轴向插件: 'ai',
  轴向: 'ai',
  其它: 'other',
  其他: 'other',
  铆钉: 'rivet',
  铆接: 'rivet',
}

// 一格安装方式（或加工费代码里拆出的工序段）→ 工序类别；认不出给 'unknown'。
// 输入可以是任何东西（工作簿的格子原样进来），先转文字再归一。
export const normalizeProcessCategory = (raw: unknown): ProcessCategoryOrUnknown => {
  // 去空白：格子里的「 SMT 」「贴 片」都按 SMT、贴片算；英文不分大小写
  const text = String(raw ?? '')
    .replace(/\s+/g, '')
    .toUpperCase()
  if (!text) return 'unknown'
  return CODES[text] ?? WORDS[text] ?? 'unknown'
}
