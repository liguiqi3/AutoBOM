// 生成 InteractiveHtmlBom 的 pcbdata（结构照上游仓库 v2.12.0 的 DATAFORMAT.md：
// https://github.com/openscopeproject/InteractiveHtmlBom/blob/v2.12.0/DATAFORMAT.md）。
// 输入的贴片坐标与板框图元都在 AD 坐标系里（Y 向上为正、mm），本函数负责翻成 ibom 的
// 坐标系（原点左上、Y 向下为正）：
//   * Y 翻转以板子的包围盒为界：y' = (miny + maxy) − y（包围盒上下边界互换后数值不变）。
//   * 旋转角：AD 的角度是 Y 向上坐标系里的逆时针角；翻转相当于把整个图绕水平线镜像，
//     镜像把转向反过来，而 ibom 渲染焊盘 / 占位框时自己再把角度反着转回去
//     （render.js 的 drawPad 是 ctx.rotate(−deg2rad(angle))），两下相抵 —— 所以
//     rotation 原样填进 pads[].angle 与 bbox.angle 即可；焊盘相对中心的偏移方向
//     按翻转后的几何算（局部 +x 方向在翻转后是 (cosθ, −sinθ)）。
//   * 圆弧：翻转把角度反号且走向反过来，startangle / endangle 互换再取负。
import { inputError } from '../shared/inputError'
import { drawingsBBox, round6, roundPoint, type OutlineDrawing } from './drawing'
import { estimatedPads, estimateFootprint } from './footprintEstimate'
import type { SolderPlacement } from './pickAndPlace'
import type { SolderBomRow } from './solderBom'

// pcbdata 的结构版本：本模块输出的结构按这个版本为准；extractIbomPage 也按它补缺省字段
export const PCBDATA_FORMAT_VERSION = 1

// 本模块产出的 pcbdata 对应的上游版本（工作台 vendored 的查看器就是这份：
// apps/web/public/vendor/ibom-v2.12.0）。buildPcbdata 把它写进 pcbdata.ibom_version；
// 升级 vendored 拷贝时两处一起核对
export const PCBDATA_IBOM_VERSION = 'v2.12.0'

export type PcbDataPad = {
  layers: Array<'F' | 'B'>
  pos: [number, number]
  size: [number, number]
  angle: number
  shape: string
  type: 'smd' | 'th'
}

// 封装自带的一幅图元（上游 DATAFORMAT 的形状：{ layer, drawing }）；本模块不产出丝印图元，恒为空数组
export type PcbDataFootprintDrawing = { layer: 'F' | 'B'; drawing: OutlineDrawing }

export type PcbDataFootprint = {
  ref: string
  center: [number, number]
  layer: 'F' | 'B'
  bbox: {
    pos: [number, number]
    angle: number
    relpos: [number, number]
    size: [number, number]
  }
  // 上游首绘路径按 for-of 无保护展开（render.js:345 drawFootprint、ibom.js:916 populateMetadata），
  // 缺键会在页面初始化时抛 TypeError。buildPcbdata 一律给数组（没有焊盘 / 图元时是空数组）；
  // extractIbomPage 原样透传别人页面的条目，可能缺这两样，渲染前的消毒再兜一道
  pads?: PcbDataPad[]
  drawings?: PcbDataFootprintDrawing[]
}

// 顶层的丝印与制造层图元（上游 DATAFORMAT 的形状）。上游 drawBgLayer（render.js:413）按
// pcbdata.drawings[layername][layer] 直接取数组展开，丝印与制造层默认渲染（util.js:569-571 的
// 默认值 + 模板 config），缺键同样在首绘处抛 TypeError
export type PcbDataLayerPair = { F: unknown[]; B: unknown[] }
export type PcbDataDrawings = { silkscreen: PcbDataLayerPair; fabrication: PcbDataLayerPair }

// BOM 行：一组 (位号, footprints 下标) 的对；id 用来区分同位号多实例（两面各一）
export type PcbDataBomRow = Array<[string, number]>

export interface PcbData {
  edges_bbox: { minx: number; miny: number; maxx: number; maxy: number }
  edges: OutlineDrawing[]
  footprints: PcbDataFootprint[]
  // 顶层的丝印与制造层图元。buildPcbdata 一律给空结构（本模块不产出丝印）；
  // extractIbomPage 原样透传别人页面的同名键，可能缺，渲染前的消毒再兜一道
  drawings?: PcbDataDrawings
  bom: {
    both: PcbDataBomRow[]
    F: PcbDataBomRow[]
    B: PcbDataBomRow[]
    // 与 ibom 同名：没有进入 BOM 表的元器件 id。本模块的流程里坐标文件是主数据，
    // 这里只有 extractIbomPage 原样透传时才会带上数值；由 BOM 行与坐标对不齐产生的情况记在 skippedRefs
    skipped: number[]
    // 契约之外的补充字段：BOM 里有、坐标里没有的位号（这些位号没有 footprints 下标，进不了 ibom 的数值 skipped）
    skippedRefs?: string[]
    // 契约之外的补充字段：上游页面自带的列值（键是 footprints 下标，值随原页面 config.fields 的次序）。
    // buildPcbdata 不产出它——固定列序的 fields 由调用方（apps/web 的 parse.ts）按自己的取值口径补；
    // extractIbomPage 把别人页面的原列序 fields 原样带回来，折算也发生在那一侧
    fields?: Record<string, string[]>
  }
  metadata: { title: string; revision?: string; company?: string; date?: string; variant?: string }
  // 上游查看器页脚显示用的版本串。这个字段不在上游的 DATAFORMAT.md 里，是生成器写进去的
  // （v2.12.0 的 core/ibom.py:332：pcbdata["ibom_version"] = config.version，version.py 的取值
  // 以 v 开头）；ibom.js 的 populateMetadata 用 /^v\d+\.\d+/ 取前缀显示，取不到会在页面初始化时
  // 抛错。buildPcbdata 一律写 PCBDATA_IBOM_VERSION；extractIbomPage 原样透传别人页面的值
  // （可能缺、可能格式不合），渲染前的消毒再兜一道（apps/web 的 viewerTemplate.ts）
  ibom_version?: string
}

export type PcbdataStats = {
  components: number
  top: number
  bottom: number
  groups: number
  withPads: number
  // 契约之外的补充字段：封装名认不出尺寸码、用了 2 × 2 兜底占位框的数量
  fallbackBbox: number
}

export type BuildPcbdataInput = {
  placements: SolderPlacement[]
  bomRows?: SolderBomRow[]
  outline?: OutlineDrawing[]
  title?: string
  revision?: string
}

export type PcbdataBuildResult = {
  pcbdata: PcbData
  stats: PcbdataStats
  warnings: string[]
}

const NO_PCBDATA_MESSAGE = '没有元器件坐标，也没有板框图元，生成不了 pcbdata'

// ── Y 翻转 ──
const flipY = (y: number, centerLine: number): number => centerLine - y

const flipPoint = (point: [number, number], centerLine: number): [number, number] => [
  round6(point[0]),
  round6(flipY(point[1], centerLine)),
]

const flipDrawing = (drawing: OutlineDrawing, centerLine: number): OutlineDrawing => {
  switch (drawing.type) {
    case 'segment':
    case 'rect':
    case 'curve':
      return {
        ...drawing,
        start: flipPoint(drawing.start, centerLine),
        end: flipPoint(drawing.end, centerLine),
        ...(drawing.type === 'curve' ? { cpa: flipPoint(drawing.cpa, centerLine), cpb: flipPoint(drawing.cpb, centerLine) } : {}),
      }
    case 'circle':
      return { ...drawing, start: flipPoint(drawing.start, centerLine) }
    case 'arc': {
      // 翻转镜像把圆弧走向反过来：起止角互换再取负（角度数值方向见 drawing.ts 的说明）。
      // 取负后整体平移回 [0, 360)（跨度不变，指向不变）
      const sweep = drawing.endangle - drawing.startangle
      const startangle = ((-drawing.endangle % 360) + 360) % 360
      return {
        ...drawing,
        start: flipPoint(drawing.start, centerLine),
        startangle: round6(startangle),
        endangle: round6(startangle + sweep),
      }
    }
    case 'polygon':
      return { ...drawing, polygons: drawing.polygons.map((contour) => contour.map((point) => flipPoint(point, centerLine))) }
  }
}

// 位号的「自然排序」键：字母前缀 + 数字，避免 R10 排在 R2 前面
const naturalRefKey = (ref: string): Array<string | number> => {
  const prefix = ref.match(/^[A-Za-z]+/)?.[0] ?? ''
  const number = ref.match(/\d+/)?.[0]
  return [prefix, number !== undefined ? Number(number) : -1]
}

export const buildPcbdata = (input: BuildPcbdataInput): PcbdataBuildResult => {
  const warnings: string[] = []
  const outline = input.outline ?? []
  const placements = input.placements

  // ── 板框包围盒（AD 坐标系，Y 向上）──
  const outlineBBox = drawingsBBox(outline)
  let boardBBox = outlineBBox
  if (!boardBBox) {
    if (placements.length === 0) {
      throw inputError(NO_PCBDATA_MESSAGE)
    }
    const margin = 3
    const xs = placements.map((placement) => placement.x)
    const ys = placements.map((placement) => placement.y)
    boardBBox = {
      minx: Math.min(...xs) - margin,
      miny: Math.min(...ys) - margin,
      maxx: Math.max(...xs) + margin,
      maxy: Math.max(...ys) + margin,
    }
    warnings.push('没有可用的板框（DXF），按元器件中心外扩 3 mm 的矩形作为板框范围')
  }

  // Y 翻转的中线：板框上下边界的中间（翻转后包围盒的 miny / maxy 数值不变）
  const centerLine = boardBBox.miny + boardBBox.maxy

  const edges = outline.map((drawing) => flipDrawing(drawing, centerLine))

  // 位号 → BOM 行（带了 BOM 表时）：板上的外形与焊盘按左表显示的那个封装名估算——
  // BOM 行的封装优先，缺了用贴片文件里的封装名（与分组、bom.fields 的取值口径一致）
  const bomRows = input.bomRows
  const refToBomRow = new Map<string, SolderBomRow>()
  if (bomRows) {
    for (const row of bomRows) {
      for (const ref of row.refs) refToBomRow.set(ref, row)
    }
  }

  // ── footprints：每个贴片位置一个条目 ──
  const footprints: PcbDataFootprint[] = []
  let fallbackBbox = 0
  let withPads = 0
  let top = 0
  let bottom = 0

  for (const placement of placements) {
    const estimate = estimateFootprint(refToBomRow.get(placement.ref)?.footprint || placement.footprint)
    if (!estimate.recognized) fallbackBbox += 1
    const center = flipPoint([placement.x, placement.y], centerLine)
    const layer: 'F' | 'B' = placement.layer === 'bottom' ? 'B' : 'F'

    const footprint: PcbDataFootprint = {
      ref: placement.ref,
      center,
      layer,
      bbox: {
        pos: center,
        angle: placement.rotation,
        relpos: [round6(-estimate.length / 2), round6(-estimate.width / 2)],
        size: [estimate.length, estimate.width],
      },
      // 本模块不产出丝印图元，恒为空数组；键必须存在——上游 drawFootprint 按 for-of 无保护展开
      // footprint.drawings（render.js:345），缺键时页面初始化在首次绘制处抛 TypeError、画布空白
      drawings: [],
    }

    // 两脚器件的两个焊盘：偏移方向按翻转后的几何算（局部 +x 在翻转后是 (cosθ, −sinθ)）。
    // pads 键必须存在（没有焊盘的给空数组）：上游 populateMetadata 按 for-of 展开 mod.pads
    // （ibom.js:916），渲染焊盘也是同样写法（render.js:353），缺键时初始化中断
    const pads = estimatedPads(estimate)
    const rad = (placement.rotation * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    footprint.pads = pads.map((pad) => ({
      layers: layer === 'F' ? ['F'] : ['B'],
      pos: [round6(center[0] + pad.offset * cos), round6(center[1] - pad.offset * sin)],
      size: pad.size,
      angle: placement.rotation,
      shape: 'rect',
      type: 'smd',
    }))
    if (pads.length > 0) withPads += 1

    footprints.push(footprint)
    if (layer === 'F') top += 1
    else bottom += 1
  }

  // ── BOM 分组：按值 + 封装 ──
  let skippedRefs: string[] | undefined

  type Group = { pairs: PcbDataBomRow; key: string }
  const groups: Group[] = []
  const groupByKey = new Map<string, Group>()
  const addToGroup = (key: string, pair: [string, number]) => {
    const existing = groupByKey.get(key)
    if (existing) {
      existing.pairs.push(pair)
      return
    }
    const group: Group = { pairs: [pair], key }
    groups.push(group)
    groupByKey.set(key, group)
  }

  const matchedRefs = new Set<string>()
  if (bomRows) {
    const unmatched: string[] = []
    placements.forEach((placement, id) => {
      matchedRefs.add(placement.ref)
      const row = refToBomRow.get(placement.ref)
      if (!row) {
        unmatched.push(placement.ref)
        // 坐标里有而 BOM 里没有的位号自成一组（值取贴片文件里的注释）
        addToGroup(`ref:${placement.ref}`, [placement.ref, id])
        return
      }
      const value = row.value || placement.comment || ''
      const footprint = row.footprint || placement.footprint
      addToGroup(`v:${value}\u0000f:${footprint}`, [placement.ref, id])
    })
    if (unmatched.length > 0) {
      warnings.push(`有 ${unmatched.length} 个位号在坐标文件里有、BOM 里没有，各成一组：${unmatched.join('、')}`)
    }
    const bomOnly: string[] = []
    if (refToBomRow.size > 0) {
      for (const [ref] of refToBomRow) {
        if (!matchedRefs.has(ref)) bomOnly.push(ref)
      }
    }
    if (bomOnly.length > 0) {
      warnings.push(`有 ${bomOnly.length} 个位号在 BOM 里有、坐标文件里没有，进不了布局：${bomOnly.join('、')}`)
      skippedRefs = bomOnly
    }
  } else {
    // 没给 BOM：每个位号自成一组，值取贴片文件里的注释
    placements.forEach((placement, id) => {
      addToGroup(`ref:${placement.ref}`, [placement.ref, id])
    })
  }

  const sortGroup = (a: Group, b: Group): number => {
    const keyA = naturalRefKey(a.pairs[0][0])
    const keyB = naturalRefKey(b.pairs[0][0])
    if (keyA[0] !== keyB[0]) return String(keyA[0]).localeCompare(String(keyB[0]))
    return (keyA[1] as number) - (keyB[1] as number)
  }
  const sortedGroups = [...groups].sort(sortGroup)

  const sideRows = (side: 'F' | 'B'): PcbDataBomRow[] =>
    sortedGroups
      .map((group) => group.pairs.filter(([, id]) => footprints[id].layer === side))
      .filter((pairs) => pairs.length > 0)

  const pcbdata: PcbData = {
    edges_bbox: {
      minx: round6(boardBBox.minx),
      miny: round6(boardBBox.miny),
      maxx: round6(boardBBox.maxx),
      maxy: round6(boardBBox.maxy),
    },
    edges,
    footprints,
    // 顶层丝印与制造层图元：本模块不产出丝印，恒为空结构。键必须存在——上游 drawBgLayer 按
    // pcbdata.drawings[layername][layer] 取数组展开（render.js:413），而丝印与制造层默认渲染
    // （util.js:507-508 的默认值 + 模板 config），缺键时首次绘制在那里抛 TypeError、画布空白
    drawings: { silkscreen: { F: [], B: [] }, fabrication: { F: [], B: [] } },
    bom: {
      both: sortedGroups.map((group) => group.pairs),
      F: sideRows('F'),
      B: sideRows('B'),
      skipped: [],
      ...(skippedRefs !== undefined ? { skippedRefs } : {}),
    },
    metadata: {
      title: input.title ?? '',
      // 四个字段一律给字符串：上游 populateMetadata 会无条件把它们写进页面（「Rev: " + undefined」的
      // 字面量就是这么来的）。没有 revision / company / date 时给空串，显示层自己的消毒再兜一道
      revision: input.revision ?? '',
      company: '',
      date: '',
    },
    // 上游 populateMetadata 的最后一句（ibom.js:940-941）用 /^v\d+\.\d+/ 取 ibom_version 的前缀
    // 写进页脚，而这句在 window.onload 里、initDone = true 之前——字段缺失时 exec 返回 null、
    // [0] 抛 TypeError，首次渲染不执行、画布永远空白。字段由上游生成器写入（core/ibom.py:332）、
    // DATAFORMAT.md 没有收录，自己建的板在这里带上 vendored 的版本
    ibom_version: PCBDATA_IBOM_VERSION,
  }

  return {
    pcbdata,
    stats: {
      components: placements.length,
      top,
      bottom,
      groups: sortedGroups.length,
      withPads,
      fallbackBbox,
    },
    warnings,
  }
}
