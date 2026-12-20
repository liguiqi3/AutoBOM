// 板框 DXF 解析：手写的最小读取器 —— 组码 / 值成对的行式结构，只关心 HEADER 段的
// $INSUNITS 与 ENTITIES 段的 LINE / CIRCLE / ARC / LWPOLYLINE / POLYLINE(VERTEX) / ELLIPSE。
// 输出 InteractiveHtmlBom 的 drawing struct（segment / circle / arc / polygon），坐标一律换算成 mm。
// 坐标系保持 DXF 的原样（Y 向上为正）；翻成 ibom 的 Y 向下在 buildPcbdata 里做。
// 角度约定见 drawing.ts：按「从 +X 轴转向 +Y 轴」计（ibom 的 Y 向下坐标系里就是顺时针；
// DXF 的圆弧角度原生就是这个数值方向，只是 Y 向上时看起来是逆时针）。
import { inputError } from '../shared/inputError'
import { DISPLAY_OUTLINE_WIDTH, round6, roundPoint, type OutlineDrawing } from './drawing'
import { decodeTextBuffer } from './textTable'

export type OutlineResult = { drawings: OutlineDrawing[]; warnings: string[] }

const BINARY_DXF_SIGNATURE = 'AutoCAD Binary DXF'

// $INSUNITS：1 = inch、4 = mm；0 / 缺省 / 其它取值按 mm 处理
const INSUNITS_MM = 4
const INSUNITS_INCH = 1

type DxfPair = { code: number; value: string }

const parsePairs = (text: string): DxfPair[] => {
  const lines = text.split(/\r\n|\n|\r/)
  // 文件尾的空行（最后一个换行符之后）不算内容
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
  const pairs: DxfPair[] = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim())
    if (!Number.isInteger(code)) {
      throw inputError('DXF 读不出来：组码 / 值不成对（文件可能不是有效的 DXF 文本）')
    }
    pairs.push({ code, value: lines[i + 1] })
  }
  return pairs
}

const toNumber = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined
  const numeric = Number(value.trim())
  return Number.isFinite(numeric) ? numeric : undefined
}

type DxfEntity = {
  type: string
  // 同一组码出现多次时按出现顺序收进同一个列表（多段线的顶点就是这样存的）
  fields: Map<number, string[]>
}

const pushField = (entity: DxfEntity, code: number, value: string) => {
  const list = entity.fields.get(code)
  if (list) list.push(value)
  else entity.fields.set(code, [value])
}

// 走一遍组码流：HEADER 段只取 $INSUNITS；ENTITIES 段把 POLYLINE 的 VERTEX 合进本体（SEQEND 收尾）
const collect = (pairs: DxfPair[]): { entities: DxfEntity[]; insunits: number | undefined } => {
  const entities: DxfEntity[] = []
  let insunits: number | undefined
  let headerVariable = ''
  let section = ''
  let current: DxfEntity | undefined
  let polyline: DxfEntity | undefined

  for (let index = 0; index < pairs.length; index += 1) {
    const { code, value } = pairs[index]

    if (code === 0) {
      const tag = value.trim()
      if (tag === 'SECTION') {
        // 段名在紧随的组码 2 里，遇到时再看
        section = 'PENDING'
        current = undefined
        polyline = undefined
        continue
      }
      if (tag === 'ENDSEC') {
        section = ''
        current = undefined
        polyline = undefined
        continue
      }
      if (tag === 'EOF') break
      if (section === 'ENTITIES') {
        if (tag === 'SEQEND') {
          polyline = undefined
          continue
        }
        current = { type: tag, fields: new Map() }
        entities.push(current)
        if (tag === 'POLYLINE') polyline = current
        continue
      }
      current = undefined
      continue
    }

    if (section === 'PENDING' && code === 2) {
      section = value.trim()
      continue
    }
    if (section === 'HEADER') {
      if (code === 9) {
        headerVariable = value.trim()
        if (headerVariable === '$INSUNITS') insunits = NaN // 先置位，值在紧随的组码里
        continue
      }
      if (headerVariable === '$INSUNITS' && code === 70 && Number.isNaN(insunits)) {
        insunits = toNumber(value)
      }
      continue
    }
    if (section === 'ENTITIES' && current) {
      // POLYLINE 的 VERTEX 实体不单独成图：坐标与 bulge 直接合进所属的 POLYLINE
      const target = current.type === 'VERTEX' && polyline ? polyline : current
      pushField(target, code, value)
    }
  }
  if (insunits !== undefined && Number.isNaN(insunits)) insunits = undefined
  return { entities, insunits }
}

type Vertex = [number, number]

// 角度归一到 [0, 360)（浮点里 −180 与 180 是同一方向，统一成后者便于对照与翻转）
const normalizeAngleDeg = (angle: number): number => ((angle % 360) + 360) % 360

// bulge 弧段：b = tan(θ/4)，θ 是从起点到终点沿「+X 转向 +Y」方向的包含角（带符号，度）。
// 圆心在弦行进方向的左侧；θ < 0（顺时针段）时把起止角对调，让输出的弧沿角度增大方向画。
const bulgeArc = (start: Vertex, end: Vertex, bulge: number, width: number): OutlineDrawing | undefined => {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const chord = Math.sqrt(dx * dx + dy * dy)
  if (chord === 0) return undefined
  const thetaDeg = ((4 * Math.atan(bulge)) * 180) / Math.PI
  const thetaRad = (thetaDeg * Math.PI) / 180
  const radius = chord / 2 / Math.sin(thetaRad / 2)
  const distance = radius * Math.cos(thetaRad / 2)
  const mid: Vertex = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
  const center: Vertex = [mid[0] + (-dy / chord) * distance, mid[1] + (dx / chord) * distance]
  const startAngle = (Math.atan2(start[1] - center[1], start[0] - center[0]) * 180) / Math.PI
  const endAngle = startAngle + thetaDeg
  const [a1raw, a2raw] = thetaDeg >= 0 ? [startAngle, endAngle] : [endAngle, startAngle]
  // 整体平移到 [0, 360)（平移量是 360 的倍数，不改变指向）
  const shift = normalizeAngleDeg(a1raw) - a1raw
  return {
    type: 'arc',
    start: roundPoint(center),
    radius: round6(Math.abs(radius)),
    startangle: round6(a1raw + shift),
    endangle: round6(a2raw + shift),
    width,
  }
}

// 多段线顶点（含每段 bulge）：闭合（标志 70 的位 1）成 polygon，开放时拆成连续的 segment / arc
const polylineToDrawings = (
  vertices: Array<{ point: Vertex; bulge: number }>,
  closed: boolean,
  width: number,
): OutlineDrawing[] => {
  if (vertices.length < 2) return []
  if (closed) {
    return [
      {
        type: 'polygon',
        // 板框是描边不是填充：上游对没有 filled: false 的 polygon 按填充画（整块涂黑）
        filled: false,
        width,
        polygons: [vertices.map((vertex) => roundPoint(vertex.point))],
      },
    ]
  }

  const drawings: OutlineDrawing[] = []
  for (let i = 0; i + 1 < vertices.length; i += 1) {
    const { point, bulge } = vertices[i]
    const next = vertices[i + 1].point
    if (bulge !== 0) {
      const arc = bulgeArc(point, next, bulge, width)
      if (arc) drawings.push(arc)
    } else {
      drawings.push({ type: 'segment', start: roundPoint(point), end: roundPoint(next), width })
    }
  }
  return drawings
}

const polygonVertices = (entity: DxfEntity, closed: boolean, width: number): OutlineDrawing[] => {
  const xs = entity.fields.get(10) ?? []
  const ys = entity.fields.get(20) ?? []
  const bulges = entity.fields.get(42) ?? []
  const vertices: Array<{ point: Vertex; bulge: number }> = []
  for (let i = 0; i < Math.min(xs.length, ys.length); i += 1) {
    const x = toNumber(xs[i])
    const y = toNumber(ys[i])
    if (x === undefined || y === undefined) continue
    vertices.push({ point: [x, y], bulge: toNumber(bulges[i]) ?? 0 })
  }
  return polylineToDrawings(vertices, closed, width)
}

// 椭圆近似成多段线：参数 t 的点 = center + major·cos(t) + minor·sin(t)。
// 整圆（参数 0..2π）输出闭合 polygon；部分椭圆输出开放折线，调用方给 warning。
const ellipseToDrawings = (entity: DxfEntity, width: number): { drawings: OutlineDrawing[]; partial: boolean } => {
  const centerX = toNumber(lastValue(entity, 10))
  const centerY = toNumber(lastValue(entity, 20))
  const majorX = toNumber(lastValue(entity, 11))
  const majorY = toNumber(lastValue(entity, 21))
  const ratio = toNumber(lastValue(entity, 40))
  if (centerX === undefined || centerY === undefined || majorX === undefined || majorY === undefined || ratio === undefined) {
    return { drawings: [], partial: false }
  }
  const startParam = toNumber(lastValue(entity, 41)) ?? 0
  const endParam = toNumber(lastValue(entity, 42)) ?? Math.PI * 2
  const majorLength = Math.sqrt(majorX * majorX + majorY * majorY)
  if (majorLength === 0) return { drawings: [], partial: false }

  const ux = majorX / majorLength
  const uy = majorY / majorLength
  const vx = -uy * ratio
  const vy = ux * ratio

  const sweep = endParam - startParam
  const steps = Math.min(360, Math.max(12, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 48)))
  const points: Vertex[] = []
  for (let i = 0; i <= steps; i += 1) {
    const t = startParam + (sweep * i) / steps
    points.push([
      centerX + majorLength * (ux * Math.cos(t) + vx * Math.sin(t)),
      centerY + majorLength * (uy * Math.cos(t) + vy * Math.sin(t)),
    ])
  }

  const full = Math.abs(Math.abs(sweep) - Math.PI * 2) < 1e-6
  if (full) {
    points.pop()
    return { drawings: [{ type: 'polygon', filled: false, width, polygons: [points.map(roundPoint)] }], partial: false }
  }
  return {
    drawings: polylineToDrawings(points.map((point) => ({ point, bulge: 0 })), false, width),
    partial: true,
  }
}

const lastValue = (entity: DxfEntity, code: number): string | undefined => {
  const values = entity.fields.get(code)
  return values && values.length > 0 ? values[values.length - 1] : undefined
}

export const parseOutlineDxf = (buffer: Buffer): OutlineResult => {
  const text = decodeTextBuffer(buffer)
  if (text.slice(0, BINARY_DXF_SIGNATURE.length) === BINARY_DXF_SIGNATURE) {
    throw inputError('暂不支持二进制 DXF：请从导出设置里选择 ASCII DXF')
  }
  if (!text.includes('SECTION')) {
    throw inputError('DXF 读不出来：文件里没有 SECTION 段（文件可能不是有效的 DXF）')
  }

  const { entities, insunits } = collect(parsePairs(text))

  const warnings: string[] = []
  const unit = insunits === INSUNITS_INCH ? 'inch' : 'mm'
  if (insunits !== undefined && insunits !== INSUNITS_MM && insunits !== INSUNITS_INCH && insunits !== 0) {
    warnings.push(`DXF 的 $INSUNITS = ${insunits}（不认这个取值），坐标按 mm 处理`)
  }
  if (unit === 'inch') warnings.push('DXF 的单位声明为 inch（$INSUNITS = 1），坐标已换算成 mm')
  // 没有声明单位（0 / 缺省）时按 mm 处理，不视为异常
  const convert = (value: number): number => round6(value * (unit === 'inch' ? 25.4 : 1))
  const convertPoint = (point: Vertex): Vertex => [convert(point[0]), convert(point[1])]
  // polylineToDrawings / ellipseToDrawings 产出的是 DXF 原始单位，统一在这里换算成 mm
  const convertDrawing = (drawing: OutlineDrawing): OutlineDrawing => {
    switch (drawing.type) {
      case 'segment':
        return { ...drawing, start: convertPoint(drawing.start), end: convertPoint(drawing.end) }
      case 'rect':
        return { ...drawing, start: convertPoint(drawing.start), end: convertPoint(drawing.end) }
      case 'circle':
        return { ...drawing, start: convertPoint(drawing.start), radius: convert(drawing.radius) }
      case 'arc':
        return { ...drawing, start: convertPoint(drawing.start), radius: convert(drawing.radius) }
      case 'curve':
        return {
          ...drawing,
          start: convertPoint(drawing.start),
          end: convertPoint(drawing.end),
          cpa: convertPoint(drawing.cpa),
          cpb: convertPoint(drawing.cpb),
        }
      case 'polygon':
        return { ...drawing, polygons: drawing.polygons.map((contour) => contour.map(convertPoint)) }
    }
  }

  const width = DISPLAY_OUTLINE_WIDTH
  const drawings: OutlineDrawing[] = []
  const unsupported = new Map<string, number>()
  let ellipseCount = 0

  for (const entity of entities) {
    switch (entity.type) {
      case 'LINE': {
        const start = toNumber(lastValue(entity, 10))
        const startY = toNumber(lastValue(entity, 20))
        const end = toNumber(lastValue(entity, 11))
        const endY = toNumber(lastValue(entity, 21))
        if (start === undefined || startY === undefined || end === undefined || endY === undefined) break
        drawings.push({
          type: 'segment',
          start: convertPoint([start, startY]),
          end: convertPoint([end, endY]),
          width,
        })
        break
      }
      case 'CIRCLE': {
        const centerX = toNumber(lastValue(entity, 10))
        const centerY = toNumber(lastValue(entity, 20))
        const radius = toNumber(lastValue(entity, 40))
        if (centerX === undefined || centerY === undefined || radius === undefined) break
        drawings.push({
          type: 'circle',
          start: convertPoint([centerX, centerY]),
          radius: convert(radius),
          width,
        })
        break
      }
      case 'ARC': {
        const centerX = toNumber(lastValue(entity, 10))
        const centerY = toNumber(lastValue(entity, 20))
        const radius = toNumber(lastValue(entity, 40))
        const startAngle = toNumber(lastValue(entity, 50))
        const endAngle = toNumber(lastValue(entity, 51))
        if (centerX === undefined || centerY === undefined || radius === undefined || startAngle === undefined || endAngle === undefined) {
          break
        }
        drawings.push({
          type: 'arc',
          start: convertPoint([centerX, centerY]),
          radius: convert(radius),
          startangle: round6(startAngle),
          endangle: round6(endAngle),
          width,
        })
        break
      }
      case 'LWPOLYLINE':
      case 'POLYLINE': {
        const closed = ((toNumber(lastValue(entity, 70)) ?? 0) & 1) === 1
        for (const drawing of polygonVertices(entity, closed, width)) {
          drawings.push(convertDrawing(drawing))
        }
        break
      }
      case 'ELLIPSE': {
        const { drawings: ellipseDrawings, partial } = ellipseToDrawings(entity, width)
        for (const drawing of ellipseDrawings) {
          drawings.push(convertDrawing(drawing))
        }
        if (ellipseDrawings.length > 0) ellipseCount += 1
        if (partial) warnings.push('部分椭圆（ELLIPSE）按开放折线近似（有损）')
        break
      }
      case 'VERTEX':
      case 'SEQEND':
        // 已并入 POLYLINE 或本就不单独成图
        break
      default:
        unsupported.set(entity.type, (unsupported.get(entity.type) ?? 0) + 1)
        break
    }
  }

  if (unsupported.size > 0) {
    const detail = [...unsupported.entries()].map(([type, count]) => `${type}×${count}`).join('、')
    warnings.push(`跳过不支持的 DXF 实体：${detail}（认 LINE / CIRCLE / ARC / LWPOLYLINE / POLYLINE / ELLIPSE）`)
  }
  if (ellipseCount > 0) {
    warnings.push(`${ellipseCount} 个椭圆按多段线近似（有损）`)
  }

  if (drawings.length === 0) {
    throw inputError('DXF 的 ENTITIES 段里没有可用的板框图元（认 LINE / CIRCLE / ARC / LWPOLYLINE / POLYLINE / ELLIPSE）')
  }

  // 板框整体平移到正坐标没有做：ibom 的视野由 edges_bbox 决定，负坐标不影响显示
  return { drawings, warnings }
}

export const probeOutline = (fileName: string): boolean => fileName.toLowerCase().endsWith('.dxf')
