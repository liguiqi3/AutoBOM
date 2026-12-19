// 物料编码的 AB 格式规则（清单第 194 节，需求 R1）：
// 物料库里不允许出现特定企业的真实物料编号。导入与存量数据修正时，把旧编号换成「AB + 数字」的对外编号，
// 原编号留在 legacyCode（materials.legacy_code）里，仍按原编号认物料的老入口（真值表「期望物料」、人工绑定、
// 价格数据导入）先认新编号、再认原编号。位于 @autobom/core，零框架/数据库依赖，导入器包、应用的快速导入与
// 测试共用这一份；迁移里的数据修正式用它的冻结副本（迁移一经发布不再随应用代码演进）。
//
// 三条转换规则（按顺序试，命中即返回）：
//   1. 去掉首尾空白后是纯数字 → AB + 左补零到 11 位（本来就不短于 11 位的照原样接在 AB 后）
//   2. 已经是 AB 编号（AB + 至少 11 位数字，字母不分大小写）→ 大写原样返回：
//      重复导入一份已经换过编号的物料库时编号不再变，幂等
//   3. 其它情形（带字母或符号、空）→ 返回 null，由调用方按顺序号分配（sequentialAbMaterialCode）
//
// 顺序号的形状：AB + (90000000000 + n)，即 AB9 开头的 11 位数字（AB90000000000 起）。
// 与补零来的编号为什么不会撞：纯数字的原编号若本来就有 11 位，AB 后面照抄原样；只有恰好 11 位、以 9 开头的
// 纯数字（90000000000–99999999999）落进顺序号区间——这一区间正是顺序号的取值范围。所以调用方写入前必须核对
// material_code 的唯一性（库内与文件内），撞了就让这一行进暂存并写明原因，不要悄悄覆盖或改号。
// 另一种要靠同一核对兜住的情形：两条不同的原编号只差前导零（"123" 与 "0123"），补零后是同一个 AB 编号；
// 文件内按原编号去重认不出它们是两条，写入时撞唯一约束，进暂存。

export const AB_MATERIAL_CODE_PATTERN = /^AB\d{11,}$/

// 顺序号的基准：AB + 90000000000 + n。n 从 0 起（调用方要避开库里已有的顺序号时，从已有最大值减去基准再加 1）
export const AB_MATERIAL_CODE_SEQUENTIAL_BASE = 90000000000

// 顺序号的形状：AB9 + 10 位数字（AB 后共 11 位）。要按形状在库里筛顺序号（取已有的最大顺序号）时用它的 source——
// PostgreSQL 的正则同样认这一段写法，应用与迁移不各写一份；少写一位就一条也对不上，起点会退回基准、与库里已有的顺序号撞上
export const AB_MATERIAL_CODE_SEQUENTIAL_PATTERN = /^AB9[0-9]{10}$/

export const sequentialAbMaterialCode = (n: number): string => `AB${AB_MATERIAL_CODE_SEQUENTIAL_BASE + n}`

export const isAbMaterialCode = (code: string): boolean => AB_MATERIAL_CODE_PATTERN.test(code)

export const abMaterialCodeOf = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const upper = trimmed.toUpperCase()
  if (AB_MATERIAL_CODE_PATTERN.test(upper)) return upper
  // 纯数字：AB + 左补零到 11 位；超过 11 位的照原样接在 AB 后（AB 后至少 11 位，pattern 兜得住）
  if (/^\d+$/.test(trimmed)) return `AB${trimmed.padStart(11, '0')}`
  return null
}
