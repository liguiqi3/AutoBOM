// 从 InteractiveHtmlBom 生成的网页里取出 pcbdata 与 config：
// 它们以 `var pcbdata = {…};` / `var config = {…};` 的形式嵌在 <script> 里，
// 是 JS 对象字面量（可能不带引号的键、单引号字符串），也可能是合法 JSON。
// 不用 eval / Function：手写一个只认对象、数组、字符串、数字、true / false / null 的小解析器，
// 遇到函数调用、变量引用、`__proto__` 键等一律整体返回 null。
// 注意：ibom 若开了压缩，pcbdata 是 JSON.parse(LZString.decompressFromBase64(…))，
// 字面量解析器认不出这种调用表达式，extractIbomPage 会返回 null —— 压缩页面不支持提取。
import { drawingsBBox, type OutlineDrawing } from './drawing'
import { PCBDATA_FORMAT_VERSION, type PcbData, type PcbDataBomRow, type PcbDataFootprint } from './pcbdata'

const MAX_DEPTH = 200
const MAX_VALUES = 500_000

type LiteralResult = { value: unknown; endIndex: number } | null

// ── 安全的对象字面量解析器 ──
const parseLiteral = (text: string, startIndex: number): LiteralResult => {
  let pos = startIndex
  let values = 0

  const skipWhitespace = () => {
    while (pos < text.length && /[\s\u00a0\uFEFF]/.test(text[pos])) pos += 1
  }

  const parseString = (): string | null => {
    const quote = text[pos]
    pos += 1
    let result = ''
    while (pos < text.length) {
      const char = text[pos]
      if (char === quote) {
        pos += 1
        return result
      }
      if (char === '\\') {
        const escape = text[pos + 1]
        pos += 2
        switch (escape) {
          case 'n':
            result += '\n'
            break
          case 't':
            result += '\t'
            break
          case 'r':
            result += '\r'
            break
          case 'b':
            result += '\b'
            break
          case 'f':
            result += '\f'
            break
          case 'v':
            result += '\v'
            break
          case '\n':
            // 行尾反斜杠：续行
            break
          case 'x': {
            const hex = text.slice(pos, pos + 2)
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null
            result += String.fromCharCode(parseInt(hex, 16))
            pos += 2
            break
          }
          case 'u': {
            const hex = text.slice(pos, pos + 4)
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null
            result += String.fromCharCode(parseInt(hex, 16))
            pos += 4
            break
          }
          default:
            if (escape === undefined) return null
            result += escape
            break
        }
        continue
      }
      result += char
      pos += 1
    }
    return null // 字符串没闭合
  }

  const parseNumber = (): number | null => {
    const match = text.slice(pos).match(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/)
    if (!match) return null
    const numeric = Number(match[0])
    if (!Number.isFinite(numeric)) return null
    pos += match[0].length
    return numeric
  }

  const parseWord = (): { ok: boolean; value?: unknown } => {
    const match = text.slice(pos).match(/^[A-Za-z_$][A-Za-z0-9_$]*/)
    if (!match) return { ok: false }
    pos += match[0].length
    if (match[0] === 'true') return { ok: true, value: true }
    if (match[0] === 'false') return { ok: true, value: false }
    if (match[0] === 'null') return { ok: true, value: null }
    // 其余标识符（变量引用、undefined、Infinity、NaN）不认
    return { ok: false }
  }

  const parseValue = (depth: number): { ok: true; value: unknown } | { ok: false } => {
    if (depth > MAX_DEPTH) return { ok: false }
    values += 1
    if (values > MAX_VALUES) return { ok: false }

    skipWhitespace()
    if (pos >= text.length) return { ok: false }

    const char = text[pos]

    if (char === '{') {
      pos += 1
      const object: Record<string, unknown> = {}
      skipWhitespace()
      if (text[pos] === '}') {
        pos += 1
        return { ok: true, value: object }
      }
      while (pos < text.length) {
        skipWhitespace()
        // 键：字符串字面量或不带引号的标识符
        let key: string | null
        if (text[pos] === '"' || text[pos] === "'") {
          key = parseString()
        } else {
          const match = text.slice(pos).match(/^[A-Za-z_$][A-Za-z0-9_$]*/)
          if (!match) return { ok: false }
          pos += match[0].length
          key = match[0]
        }
        if (key === null) return { ok: false }
        // 原型链污染键：整段不解析
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') return { ok: false }
        skipWhitespace()
        if (text[pos] !== ':') return { ok: false }
        pos += 1
        const parsed = parseValue(depth + 1)
        if (!parsed.ok) return parsed
        object[key] = parsed.value
        skipWhitespace()
        if (text[pos] === ',') {
          pos += 1
          skipWhitespace()
          // 尾逗号（JS 允许）：后一个字符就是收括号时结束
          if (text[pos] === '}') {
            pos += 1
            return { ok: true, value: object }
          }
          continue
        }
        if (text[pos] === '}') {
          pos += 1
          return { ok: true, value: object }
        }
        return { ok: false }
      }
      return { ok: false }
    }

    if (char === '[') {
      pos += 1
      const array: unknown[] = []
      skipWhitespace()
      if (text[pos] === ']') {
        pos += 1
        return { ok: true, value: array }
      }
      while (pos < text.length) {
        const parsed = parseValue(depth + 1)
        if (!parsed.ok) return parsed
        array.push(parsed.value)
        skipWhitespace()
        if (text[pos] === ',') {
          pos += 1
          skipWhitespace()
          // 尾逗号（JS 允许）
          if (text[pos] === ']') {
            pos += 1
            return { ok: true, value: array }
          }
          continue
        }
        if (text[pos] === ']') {
          pos += 1
          return { ok: true, value: array }
        }
        return { ok: false }
      }
      return { ok: false }
    }

    if (char === '"' || char === "'") {
      const value = parseString()
      return value === null ? { ok: false } : { ok: true, value }
    }

    if (char === '-' || char === '+' || (char >= '0' && char <= '9')) {
      const value = parseNumber()
      return value === null ? { ok: false } : { ok: true, value }
    }

    const word = parseWord()
    return word.ok ? { ok: true, value: word.value } : { ok: false }
  }

  const result = parseValue(0)
  if (!result.ok) return null
  return { value: result.value, endIndex: pos }
}

// ── 从 HTML 里找 `var xxx =` 的字面量 ──
const findDeclaration = (html: string, name: string): number | null => {
  const match = html.match(new RegExp(`\\b(?:var|let|const)\\s+${name}\\s*=`))
  if (!match || match.index === undefined) return null
  return match.index + match[0].length
}

const extractVariable = (html: string, name: string): unknown | undefined => {
  const start = findDeclaration(html, name)
  if (start === null) return undefined
  const result = parseLiteral(html, start)
  if (!result) return undefined
  return result.value
}

// ── 按 PCBDATA_FORMAT_VERSION 规范化：缺的字段补默认值，多余字段原样保留 ──
const asNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

const normalizePoint = (value: unknown): [number, number] | undefined => {
  if (Array.isArray(value) && value.length >= 2) {
    const x = asNumber(value[0])
    const y = asNumber(value[1])
    if (x !== undefined && y !== undefined) return [x, y]
  }
  return undefined
}

const normalizeFootprint = (value: unknown): PcbDataFootprint => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    // 结构不对的条目原样放回（保持下标与 bom id 的对应），渲染时会被忽略
    return value as PcbDataFootprint
  }
  const entry = value as Record<string, unknown>
  const center = normalizePoint(entry.center) ?? [0, 0]
  const bbox = (entry.bbox && typeof entry.bbox === 'object' && !Array.isArray(entry.bbox) ? entry.bbox : {}) as Record<string, unknown>
  return {
    ...(entry as unknown as PcbDataFootprint),
    ref: typeof entry.ref === 'string' ? entry.ref : '',
    center,
    layer: entry.layer === 'B' ? 'B' : 'F',
    bbox: {
      pos: normalizePoint(bbox.pos) ?? center,
      angle: asNumber(bbox.angle) ?? 0,
      relpos: normalizePoint(bbox.relpos) ?? [0, 0],
      size: normalizePoint(bbox.size) ?? [2, 2],
    },
    ...(Array.isArray(entry.pads) ? { pads: entry.pads } : {}),
  }
}

// 上游页面自带的 bom.fields 必须带回去：键是 footprints 下标，值的次序随原页面 config.fields
//（ibom.js 的 BOM 表按它渲染「值 / 封装」等列，util.js:211-213 还按它重算 parsedValues）。
// 此前重建 bom 时把它丢了，调用方折算「值 / 封装」时已经拿不到、列表两列全空。
// 只留对象里值是数组的条目，数组元素统一成字符串（上游列值本来就是字符串，数字等退化输入转成文字）
const bomFieldsFromRaw = (value: unknown): Record<string, string[]> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => Array.isArray(item))
  if (entries.length === 0) return null
  return Object.fromEntries(
    entries.map(([key, item]) => [key, (item as unknown[]).map((item) => (item === null || item === undefined ? '' : String(item)))]),
  )
}

const normalizePcbdata = (value: unknown): PcbData | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>

  const edges = Array.isArray(raw.edges) ? (raw.edges as OutlineDrawing[]) : []
  const footprints = Array.isArray(raw.footprints) ? raw.footprints.map(normalizeFootprint) : []

  const bboxFromEdges = drawingsBBox(edges)
  const rawBbox = (raw.edges_bbox && typeof raw.edges_bbox === 'object' ? raw.edges_bbox : {}) as Record<string, unknown>
  const edges_bbox = {
    minx: asNumber(rawBbox.minx) ?? bboxFromEdges?.minx ?? 0,
    miny: asNumber(rawBbox.miny) ?? bboxFromEdges?.miny ?? 0,
    maxx: asNumber(rawBbox.maxx) ?? bboxFromEdges?.maxx ?? 0,
    maxy: asNumber(rawBbox.maxy) ?? bboxFromEdges?.maxy ?? 0,
  }

  const rawBom = (raw.bom && typeof raw.bom === 'object' && !Array.isArray(raw.bom) ? raw.bom : {}) as Record<string, unknown>
  const bomRows = (rows: unknown): PcbDataBomRow[] => (Array.isArray(rows) ? (rows as PcbDataBomRow[]) : [])

  const rawMetadata = (raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata) ? raw.metadata : {}) as Record<string, unknown>
  const metadata: PcbData['metadata'] = { title: typeof rawMetadata.title === 'string' ? rawMetadata.title : '' }
  for (const field of ['revision', 'company', 'date', 'variant'] as const) {
    if (typeof rawMetadata[field] === 'string') metadata[field] = rawMetadata[field] as string
  }

  const fields = bomFieldsFromRaw(rawBom.fields)
  const bom: PcbData['bom'] = {
    both: bomRows(rawBom.both),
    F: bomRows(rawBom.F),
    B: bomRows(rawBom.B),
    skipped: Array.isArray(rawBom.skipped) ? rawBom.skipped.filter((id): id is number => typeof id === 'number') : [],
    ...(Array.isArray(rawBom.skippedRefs) ? { skippedRefs: rawBom.skippedRefs.filter((ref): ref is string => typeof ref === 'string') } : {}),
    ...(fields ? { fields } : {}),
  }

  return {
    ...(raw as unknown as PcbData),
    edges_bbox,
    edges,
    footprints,
    bom,
    metadata,
  }
}

export type ExtractedIbomPage = {
  pcbdata: PcbData
  config?: Record<string, unknown>
}

export const extractIbomPage = (html: string): ExtractedIbomPage | null => {
  const rawPcbdata = extractVariable(html, 'pcbdata')
  if (rawPcbdata === undefined) return null
  const pcbdata = normalizePcbdata(rawPcbdata)
  if (!pcbdata) return null

  const configValue = extractVariable(html, 'config')
  const config = configValue !== undefined && configValue !== null && typeof configValue === 'object' && !Array.isArray(configValue)
    ? (configValue as Record<string, unknown>)
    : undefined

  return config ? { pcbdata, config } : { pcbdata }
}

// 暴露给用例：字面量解析器的行为单独验证（危险输入返回 null）
export const parseObjectLiteralForTest = (text: string): { value: unknown; endIndex: number } | null => parseLiteral(text, 0)

// 结构版本随导出（调用方用来判断兼容性）
export { PCBDATA_FORMAT_VERSION }
