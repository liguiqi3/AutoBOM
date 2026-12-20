// InteractiveHtmlBom 的 drawing struct（segment / rect / circle / arc / curve / polygon），
// 字段名照上游仓库 v2.12.0 的 DATAFORMAT.md（开源项目 openscopeproject/InteractiveHtmlBom 的数据说明）：
// https://github.com/openscopeproject/InteractiveHtmlBom/blob/v2.12.0/DATAFORMAT.md
// 坐标一律 mm；ibom 的坐标约定是原点在左上、Y 向下为正、角度从 +X 轴顺时针计。
export type OutlineDrawing =
  | { type: 'segment'; start: [number, number]; end: [number, number]; width: number }
  | { type: 'rect'; start: [number, number]; end: [number, number]; width: number }
  | { type: 'circle'; start: [number, number]; radius: number; width: number }
  | {
      type: 'arc'
      // start 是圆心；startangle / endangle 按顺时针从 +X 轴计（度）
      start: [number, number]
      radius: number
      startangle: number
      endangle: number
      width: number
    }
  | {
      type: 'curve'
      start: [number, number]
      end: [number, number]
      cpa: [number, number]
      cpb: [number, number]
      width: number
    }
  | {
      type: 'polygon'
      // pos / angle 可选：ibom 里 polygon 可带自己的位姿，板框这里不带（直接给绝对坐标）。
      // 注意上游查看器（render.js:237-238）在没有 svgpath 时直接读 shape.pos / shape.angle——
      // 查看器消毒层（viewerTemplate.ts 的 withPolygonPose）给缺位姿的 polygon 补 pos [0, 0]、angle 0。
      // filled 不写时上游按「填充」画（render.js:241-247：只有 filled 存在且为 false 才描边）——板框一律写 false
      pos?: [number, number]
      angle?: number
      filled?: boolean
      width: number
      polygons: Array<Array<[number, number]>>
    }

// 显示用线宽：DXF 里线宽常常缺失或为 0，画出来看不见，统一给一个保守值
export const DISPLAY_OUTLINE_WIDTH = 0.15

// ── 包围盒 ──
// 圆弧用整圆的包围盒近似（取的是安全上界，足够用来定视野与 Y 翻转的中线）
export const drawingBBox = (
  drawing: OutlineDrawing,
): { minx: number; miny: number; maxx: number; maxy: number } | undefined => {
  const points: Array<[number, number]> = []
  switch (drawing.type) {
    case 'segment':
    case 'rect':
      points.push(drawing.start, drawing.end)
      break
    case 'circle':
    case 'arc':
      points.push(
        [drawing.start[0] - drawing.radius, drawing.start[1] - drawing.radius],
        [drawing.start[0] + drawing.radius, drawing.start[1] + drawing.radius],
      )
      break
    case 'curve':
      points.push(drawing.start, drawing.end, drawing.cpa, drawing.cpb)
      break
    case 'polygon':
      for (const contour of drawing.polygons) points.push(...contour)
      break
  }
  if (points.length === 0) return undefined
  return {
    minx: Math.min(...points.map((point) => point[0])),
    miny: Math.min(...points.map((point) => point[1])),
    maxx: Math.max(...points.map((point) => point[0])),
    maxy: Math.max(...points.map((point) => point[1])),
  }
}

export const drawingsBBox = (
  drawings: readonly OutlineDrawing[],
): { minx: number; miny: number; maxx: number; maxy: number } | undefined => {
  let bbox: { minx: number; miny: number; maxx: number; maxy: number } | undefined
  for (const drawing of drawings) {
    const part = drawingBBox(drawing)
    if (!part) continue
    bbox = bbox
      ? {
          minx: Math.min(bbox.minx, part.minx),
          miny: Math.min(bbox.miny, part.miny),
          maxx: Math.max(bbox.maxx, part.maxx),
          maxy: Math.max(bbox.maxy, part.maxy),
        }
      : part
  }
  return bbox
}

// 数值收敛到 6 位小数：ibom 自己生成 pcbdata 时也做 round_floats(…, 6)，避免浮点尾巴
export const round6 = (value: number): number => Number(value.toFixed(6))

export const roundPoint = (point: [number, number]): [number, number] => [round6(point[0]), round6(point[1])]
