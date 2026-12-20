import type { Payload } from 'payload'

import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { putObject } from '@/lib/storage/objectStorage'

import { buildBoardPcbdata, PCBDATA_FORMAT_VERSION, type OutlineDrawing, type SolderBomRow, type SolderPlacement } from './parse'

// 演示板（清单第 194 节）：运行时生成的一块虚构板子，给在线演示与本地试用看「BOM焊接」的样子。
// 公司与板名用示例数据包里现成的虚构名字（lib/samples/samplePack/fiction.ts：ExampleWorks 与它的控制板），
// 不编新的公司；元件的值只写通用描述，不写真实厂商料号。
// 只建一次：按「标题 + 建立人」查到了就复用（seed:demo 幂等口径）；进度不预置，留给演示的人自己勾。
// pcbdata 走与上传同一个 buildBoardPcbdata：Y 轴翻转、板框与焊盘都在解析那一路处理，这边只给输入。
// 板框给圆角矩形（一个 polygon 图元，四段圆角各用 6 个点近似）；坐标按 AD 口径给（Y 向上），buildPcbdata 翻成 ibom 的方向。

// 板子规格（纯函数，单元用例直接测）：一块 100 × 80 mm 的双面板，圆角矩形板框，70 余个位号
export type DemoBoardSpec = {
  title: string
  company: string
  placements: SolderPlacement[]
  bomRows: SolderBomRow[]
  outlineDrawings: OutlineDrawing[]
}

const BOARD = { left: 5, top: 5, right: 95, bottom: 75, cornerRadius: 5 }

// 圆角矩形的板框（AD 坐标系：Y 向上）：四条直边加四段圆角，合成一个闭合多边形
const roundedRectOutline = (): OutlineDrawing => {
  const { left, top, right, bottom, cornerRadius: r } = BOARD
  const points: Array<[number, number]> = []
  const corner = (cx: number, cy: number, startAngle: number) => {
    for (let step = 0; step <= 6; step += 1) {
      const angle = startAngle + (step / 6) * 90
      const rad = (angle * Math.PI) / 180
      points.push([Math.round((cx + r * Math.cos(rad)) * 1e4) / 1e4, Math.round((cy + r * Math.sin(rad)) * 1e4) / 1e4])
    }
  }
  // 从左下角出发逆时针绕一圈（AD 坐标系里 +Y 向上）
  corner(left + r, bottom - r, 180)
  for (let x = left + r; x <= right - r; x += 5) points.push([x, bottom])
  corner(right - r, bottom - r, 270)
  for (let y = bottom - r; y >= top + r; y -= 5) points.push([right, y])
  corner(right - r, top + r, 0)
  for (let x = right - r; x >= left + r; x -= 5) points.push([x, top])
  corner(left + r, top + r, 90)
  for (let y = top + r; y <= bottom - r; y += 5) points.push([left, y])
  // 板框是描边不是填充：上游对没有 filled: false 的 polygon 按填充画（整块涂黑）
  return { type: 'polygon', filled: false, width: 0.15, polygons: [points] }
}

// 元件清单：常见封装的阻容感与几个 IC / 连接器，值与备注都是通用描述（不写真实厂商料号）。
// 底面的四只电阻与四只电容单独一行（焊接时先焊底面）
const FAMILIES = [
  { prefix: 'R', count: 28, footprint: 'R0603', value: (at: number) => `${['10', '100', '470', '1k', '2.2k', '4.7k', '10k', '47k'][at % 8]}Ω`, note: '贴片电阻', layer: 'top' as const },
  { prefix: 'R', count: 4, footprint: 'R0805', value: (at: number) => `${['0', '10', '4.7', '22'][at % 4]}Ω`, note: '贴片电阻（底面）', layer: 'bottom' as const },
  { prefix: 'C', count: 16, footprint: 'C0402', value: (at: number) => `${['100nF', '10nF', '1µF', '22pF'][at % 4]}`, note: '贴片电容', layer: 'top' as const },
  { prefix: 'C', count: 4, footprint: 'C0603', value: (at: number) => `${['10µF', '4.7µF'][at % 2]}`, note: '贴片电容', layer: 'top' as const },
  { prefix: 'C', count: 4, footprint: 'C0402', value: () => '100nF', note: '贴片电容（底面）', layer: 'bottom' as const },
  { prefix: 'L', count: 2, footprint: 'L0805', value: (at: number) => `${['10µH', '4.7µH'][at % 2]}`, note: '功率电感', layer: 'top' as const },
  { prefix: 'D', count: 3, footprint: 'SOD-123', value: (at: number) => ['开关二极管', '肖特基二极管', '稳压二极管'][at % 3], note: '二极管', layer: 'top' as const },
  { prefix: 'Q', count: 2, footprint: 'SOT-23', value: (at: number) => ['NPN 三极管', 'PMOS 管'][at % 2], note: '三极管', layer: 'top' as const },
  { prefix: 'U', count: 4, footprint: 'SOIC-8', value: (at: number) => ['运放', 'CAN 收发器', '存储器', '电源 IC'][at % 4], note: '集成电路', layer: 'top' as const },
  { prefix: 'J', count: 3, footprint: 'HDR-2X5', value: (at: number) => ['排针 2×5', '接线端子 3P', '排针 1×4'][at % 3], note: '连接器', layer: 'top' as const },
  { prefix: 'Y', count: 1, footprint: 'XTAL-3225', value: () => '晶振 12MHz', note: '晶振', layer: 'top' as const },
  { prefix: 'SW', count: 1, footprint: 'BUTTON-3225', value: () => '轻触开关', note: '开关', layer: 'top' as const },
  { prefix: 'F', count: 1, footprint: 'F1206', value: () => '自恢复保险丝', note: '保险丝', layer: 'top' as const },
]

// 每个家族用一段连续的编号（R1–R28、R29–R32……），位号不跨家族重复；
// BOM 行按「值 + 封装」给（真实解析的 SolderBomRow：一行一组 refs），备注随行带家族的说明
export const demoBoardSpec = (): DemoBoardSpec => {
  const placements: SolderPlacement[] = []
  const noteByRef = new Map<string, string>()
  const counters = new Map<string, number>()
  // 元件按行摆：一行 12 个，间距 7.5 mm；旋转角四个方向轮换，看得出来翻好之后的角度是跟着走的
  let slot = 0
  for (const family of FAMILIES) {
    const start = counters.get(family.prefix) ?? 0
    for (let at = 0; at < family.count; at += 1) {
      const ref = `${family.prefix}${start + at + 1}`
      counters.set(family.prefix, start + at + 1)
      const column = slot % 12
      const row = Math.floor(slot / 12)
      slot += 1
      const value = family.value(at)
      noteByRef.set(ref, family.note)
      placements.push({
        ref,
        footprint: family.footprint,
        x: BOARD.left + 10 + column * 7.5,
        y: BOARD.top + 10 + row * 7.5,
        rotation: (slot % 4) * 90,
        layer: family.layer,
        comment: value,
      })
    }
  }
  // BOM 按「值 + 封装」分组（真实解析的 SolderBomRow：一行一组 refs）
  const groups = new Map<string, SolderBomRow>()
  for (const placement of placements) {
    const key = `${placement.comment}\u0000${placement.footprint}`
    const row = groups.get(key) ?? { refs: [], value: placement.comment ?? '', footprint: placement.footprint, quantity: 0, comment: noteByRef.get(placement.ref), extra: {} }
    row.refs.push(placement.ref)
    row.quantity += 1
    groups.set(key, row)
  }
  return {
    title: 'ExampleWorks_ControlBoard_R03',
    company: 'ExampleWorks',
    placements,
    bomRows: [...groups.values()],
    outlineDrawings: [roundedRectOutline()],
  }
}

// 给演示库建这块板子（seed:demo 里调用）：已有同名板子（同一建立人）就复用，不重复建。
// 没有原始文件（板子是运行时生成的），pcbdata JSON 照常进对象存储
export const createDemoBoard = async (payload: Payload, input: { userId: string; customerId?: string }): Promise<{ id: string; created: boolean }> => {
  const spec = demoBoardSpec()
  const existing = await payload.find({
    collection: 'solder-boards',
    where: { and: [{ title: { equals: spec.title } }, { createdBy: { equals: input.userId } }] },
    limit: 1,
    overrideAccess: true,
  })
  if (existing.docs[0]) return { id: String(existing.docs[0].id), created: false }

  const built = await buildBoardPcbdata({ placements: spec.placements, bomRows: spec.bomRows, outline: spec.outlineDrawings, title: spec.title })
  built.pcbdata.metadata.company = spec.company
  const pcbdataBuffer = Buffer.from(JSON.stringify(built.pcbdata), 'utf8')
  const stored = await putObject({ type: 'export', originalFilename: `pcbdata-demo-${Date.now()}.json`, buffer: pcbdataBuffer, contentType: 'application/json' })
  const pcbdataFile = await ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    originalFilename: stored.filename,
    mimeType: 'application/json',
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    uploadedBy: input.userId,
    sourceType: 'export',
  })
  const record = await payload.create({
    collection: 'solder-boards',
    data: {
      title: spec.title,
      source: 'pick-place+bom',
      customer: input.customerId ?? null,
      componentCount: built.stats.components,
      topCount: built.stats.top,
      bottomCount: built.stats.bottom,
      groupCount: built.stats.groups,
      bboxMinX: built.pcbdata.edges_bbox.minx,
      bboxMinY: built.pcbdata.edges_bbox.miny,
      bboxMaxX: built.pcbdata.edges_bbox.maxx,
      bboxMaxY: built.pcbdata.edges_bbox.maxy,
      pcbdataFile: pcbdataFile.id,
      inputFiles: [],
      formatVersion: PCBDATA_FORMAT_VERSION,
      warnings: ['演示板由系统生成：贴装、BOM 与板框都是虚构的示例数据。'],
      createdBy: input.userId,
    },
    overrideAccess: true,
  })
  return { id: String(record.id), created: true }
}
