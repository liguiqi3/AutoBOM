// 加工费用代码：物料库工作簿第二页的一列（九百多种写法，「工序-封装」的写法，
// 分隔符与大小写不统一，PRD R2 核过现状）。这里给两件事：
//   1. normalizeFeeCode：归一成一个键（去空白、统一大写、分隔符统一成「-」），存原文之外的这个键；
//   2. splitFeeCode：把键拆回工序类别与封装键（封装键用 matching/packageKeyOf 的同一套归一），
//      拆不出的部分留空（undefined）——比如首段认不出工序、或者整段就是封装名。
import { packageKeyOf } from '../matching/packageKey'
import { normalizeProcessCategory } from './processCategory'
import type { ProcessCategory } from './types'

const SEPARATORS = /[\s\-_]+/g
const LEADING_OR_TRAILING_SEPARATORS = /^[\s\-_]+|[\s\-_]+$/g

// 加工费用代码 → 键：'smt_0603 '、'SMT-0603'、'smt 0603' 都归一成 'SMT-0603'。
// 只统一已有的分隔符，不往没有分隔符的写法里插（'SMT0603' 原样留，拆分时拆不出就留空）。
export const normalizeFeeCode = (raw: unknown): string => {
  // 先去首尾的分隔符（'-SMT-0603-' 这类），再把中间的空白 / 连字符 / 下划线统一成一个「-」；
  // 全是分隔符的格子（'-'、'--'、'_'）归一之后是空串，等于没有代码
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(LEADING_OR_TRAILING_SEPARATORS, '')
    .replace(SEPARATORS, '-')
}

// 加工费用代码键 → 工序类别与封装键。首段认得出工序类别时按「工序-封装」拆；
// 首段认不出（比如 'SOT-23' 的 SOT 不是工序）时整段当封装去归一。
// 输入先过一遍 normalizeFeeCode，所以直接喂工作簿原文也可以。
export const splitFeeCode = (
  raw: unknown,
): { processCategory?: ProcessCategory; packageKey?: string } => {
  const key = normalizeFeeCode(raw)
  if (!key) return {}
  const parts = key.split('-')
  const head = normalizeProcessCategory(parts[0])
  if (parts.length >= 2 && head !== 'unknown') {
    return { processCategory: head, packageKey: packageKeyOf(parts.slice(1).join('-')) || undefined }
  }
  return { packageKey: packageKeyOf(key) || undefined }
}
