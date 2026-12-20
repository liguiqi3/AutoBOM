// 查看器页面模板（纯函数，不碰 Node 与数据库；单元用例直接测它的转义与结构）。
//
// 安全边界（写清楚，别处的注释只留一句话）：
//   1. 用户上传的 ibom 网页永远不原样回给浏览器——上传只经 parse.ts 的 extractIbomPageData 取出 pcbdata，
//      页面永远是这份我们自己写的模板加上用户的数据；
//   2. pcbdata 与标题等注入点全部经 JSON.stringify 后把 `<` 转义成 `\u003c`（同时处理 U+2028/2029），
//      防止数据里出现 `</script>` 把脚本标签提前闭合（逆向用例会验证不转义时的写法确实能逃逸）；
//   3. 上游会把 pcbdata 里的字符串原样写进 innerHTML（ibom.js 的 populateMetadata 与 BOM 行渲染），
//      所以在注入前对会进 innerHTML 的字段做显示消毒（sanitizePcbdataForViewer）：标题、版本、公司、日期、
//      BOM 的值 / 注释按「显示文本」处理（HTML 转义 + 去控制字符）；位号按「要回传父页面做匹配」处理，
//      只做 HTML 转义——桥接脚本回传前按同一套实体精确反转义（REF_DECODE_JS），父页面的左表与进度
//      按原始位号匹配，两边对得上。上游文件（public/vendor/ibom-v2.12.0/）一个字节不改；
//   4. 我们的 overlay 样式与桥接脚本是本文件里的静态字符串，不拼任何用户输入；
//   5. 查看器路由（(workbench)/solder/[id]/viewer/route.ts）带 Content-Security-Policy 响应头做第二道防线：
//      页面里有内联配置 / 数据脚本、内联样式与上游模板自带的事件属性，脚本与样式因此带 'unsafe-inline'，
//      收得最紧的是外链脚本来源、对象与外连（default-src 'none'）。政策就是下面的 VIEWER_CSP，
//      路由的响应必须带上它（守护用例钉住，e2e 在真实环境再核一遍响应头）。
//
// 高亮桥（与上游的接法，见 interactivehtmlbom v2.12.0 的 ibom.js / render.js / util.js）：
//   行 → 板：上游 BOM 行的处理器是 createRowHighlightHandler（ibom.js），它把
//   highlightedFootprints（footprints 数组的下标）赋值后调 drawHighlights()（render.js）。
//   我们不从父页面去点隐藏的 BOM 行，而是直接设这些全局量再重画——不触发 HIGHLIGHT_EVENT，
//   避免把父页面刚发的选择又回传一遍。
//   板 → 行：上游在画布点击时走 render.js 的 handleMouseClick → ibom.js 的 footprintsClicked →
//   footprintIndexToHandler[refIndex]()（BOM 行处理器），处理器经 util.js 的
//   EventHandler.emitEvent(IBOM_EVENT_TYPES.HIGHLIGHT_EVENT, { rowid, refs, net }) 发事件。
//   桥接脚本用 EventHandler.registerCallback 订阅它，把 refs（位号名）postMessage 给父页面。
// 只引 pcbdata 的结构版本常量：走导入器包的焊接子路径，不从包的入口引（入口带着读文件与解析工作簿的那些模块）
import { PCBDATA_IBOM_VERSION } from '@autobom/importers/solder'

// 查看器页面的内容安全策略（上面第 5 条说的第二道防线），查看器路由把它放进响应头。
// 'unsafe-inline' 的理由：页面里有内联的配置 / 数据脚本（config 与 pcbdata）与内联样式，上游模板
// 自带 onclick / onchange 事件属性，上游文件一个字节不改；能收的都收住——外链脚本只认本站、
// 对象与嵌套框架收掉、外连只认本站、图片认 data:（上游样式的图标是 data: URI）
export const VIEWER_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

export type ViewerTemplateInput = {
  pcbdata: unknown
  // 父页面带在 iframe 地址上的主题（?theme=dark|light）；主题切换时父页面重新加载 iframe
  dark: boolean
  title: string
}

// 注入 <script> 的 JSON：< 转成 \u003c（</script> 逃逸不了），行分隔符转成 \u2028/\u2029 转义写法
export const escapeJsonForScript = (json: string): string =>
  json.replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

// ── 显示消毒（sanitizePcbdataForViewer 用）──
// 显示文本：HTML 转义 + 去掉控制字符（C0 里留 \t \n，另去 C1 与 DEL）——这些字段只进 innerHTML 与
// document.title，不参与任何匹配，多去掉的字符不影响别的判断
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F]/g
const escapeDisplayText = (text: string): string => escapeHtml(text.replace(CONTROL_CHARS, ''))

// 位号：只做 HTML 转义、字符原样保留。位号既要显示（上游 References 列走 innerHTML），
// 又要回传父页面按原始位号匹配左表与进度——桥接脚本回传前按同一套实体精确反转义（REF_DECODE_JS），
// 这里多去一个字符，父页面那边的匹配就少一分对上的可能
const escapeRefText = (text: string): string => escapeHtml(text)

// 位号反转义的唯一源码：桥接脚本把这份字符串嵌进页面，单元用例直接执行它验证与 escapeRefText 成对。
// 只反转义我们转义的那五个实体——escapeRefText 先把 `&` 变成 `&amp;`，所以数据里本来就写着
// `&lt;` 的位号存进 pcbdata 的是 `&amp;lt;`，反转义回来还是 `&lt;`，任意字符串都能还原
export const REF_DECODE_JS = `function decodeRefText(text) {
  return String(text).replace(/&(amp|lt|gt|quot|#39);/g, function (m, entity) {
    return entity === 'amp' ? '&' : entity === 'lt' ? '<' : entity === 'gt' ? '>' : entity === 'quot' ? '"' : "'";
  });
}`

// ── 会进上游 innerHTML 的字段，注入前在这里消毒 ──
// 位点（上游 v2.12.0，逐处核过）：
//   ibom.js:895-898  metadata.title / revision / company / date → populateMetadata 的 innerHTML；
//   ibom.js:724      BOM 行的位号列（references.map(r => r[0])）→ td.innerHTML；
//   ibom.js:748      BOM 行的字段值（bom.fields[id][i]）→ td.innerHTML，ibom.js:742-744 还会把
//                    长得像 URL 的值拼进 `<a href="${item}">`——引号转义后属性断不开；
//   ibom.js:673      netlist 视图的网名（pcbdata.nets）→ td.innerHTML（我们自己的板子没有 nets，
//                    别人导出的网页会带，一并转义）；
//   ibom.js:940-941  ibom_version 的前缀写进页脚的 github-link——不是任意的 innerHTML 注入点，
//                    但字段缺失或格式不合会让 exec 返回 null、[0] 抛 TypeError，页面初始化中断：
//                    在这里兜底成 vendored 的版本（详见下面的 ibomVersion）；
//   render.js 的文字全画在 canvas 上（fillText），canvas 不解析 HTML，footprints[].ref 不转义——
//   板上画出来的位号保持原样。
//
// 除消毒之外，这里还统一兜底上游初始化与首次绘制路径上无保护读取的结构字段（对自建板是
// buildPcbdata 已经产出的第二道保险，对别人导出的退化网页是唯一的兜底；上游 vendor 文件
// 一个字节不改，缺了就在 onload 或首次绘制处抛 TypeError、画布空白）。兜底分两层，位点
// 逐处核过——键级（字段存在且类型对）：
//   util.js:3-4      metadata.title / revision 在脚本加载时拼 storagePrefix；
//   ibom.js:908      pcbdata.footprints.length；ibom.js:909 pcbdata.bom.skipped.includes(i)；
//   ibom.js:916      for (var pad of mod.pads)——每个封装的 pads 必须是数组；
//   ibom.js:932-934  bom.F / B / both 的 length——都必须是数组；
//   util.js:210-213  bom.both.slice() 与 for-in bom.fields 后 parseValue(fields[id][0])——
//                    fields 必须是对象、每个值是数组；
//   ibom.js:737      populateBomBody 按 pcbdata.bom.fields[id][field_index] 直读——
//                    分组里出现过的每个下标都要有 fields 键；
//   render.js:638    recalcLayerScale 读 edges_bbox 的四个数——缺了缩放算成 NaN，画布不抛错但全黑；
//   render.js:345    for (var drawing of footprint.drawings)——每个封装的 drawings 必须是数组；
//   render.js:353    for (var pad of footprint.pads)——同 pads；
//   render.js:372    for (var edge of pcbdata.edges)——edges 必须是数组；
//   render.js:237-238  drawPolygonShape：没有 svgpath 的 polygon 直接读 shape.pos / shape.angle——
//                    板框 DXF 转出来的 polygon 直接给绝对坐标、不带位姿（drawing.ts 的 polygon 可省
//                    pos / angle），缺 pos 时 translate 抛 TypeError（「shape.pos is not iterable」）、
//                    onload 在 initDone = true 之前中断（演示板带板框，端到端第一次真跑就撞上）；
//                    消毒层给缺位姿的 polygon 补 pos [0, 0]、angle 0；
//   render.js:413    pcbdata.drawings[layername][layer]——silkscreen / fabrication 的 F、B 四组
//                    都必须是数组（两层默认渲染，util.js:507-508 + 模板 config）。
// 元素级（数组本身在、元素形状不对时上游同样崩）：
//   ibom.js:910-911 与 :916  populateMetadata 逐个封装读 mod.layer 与 mod.pads——footprints
//                    的元素必须是对象（null 在 :911、数字与数组在 :916 抛 TypeError）；
//   util.js:237      parseValue 第一句 val.replace——fields 条目的 Value 列必须是字符串，
//                    空数组条目在 util.js:213 把 undefined 传进去、onload 中断；
//   ibom.js:724 与 :737  populateBomBody 对每组调 references.map、逐对读 r[0] / r[1]——
//                    分组的元素必须是数组；
//   ibom.js:549、:606、:613  四个列头的排序闭包取每组第一对（a[0][1]、a[i][0]）——组不能
//                    为空，占位对保证每组至少一对；
//   render.js:787-799 与 :329-336  点击命中与高亮框读封装的 layer 与 bbox 的 pos / angle /
//                    relpos / size——占位封装把这几个键一并给全。
// 原样放行的用户数据元素（真实封装的 pads、edges 与顶层 drawings 的图元、skipped 的下标、
// nets 的网名）不在这里深检：正常导出不会产出畸形元素，上游对这类输入同样会崩，这里只保证
// 我们自己兜底生成的元素是上游读得通的形状。唯一的例外是 polygon 图元的位姿（render.js:237-238
// 直接读 shape.pos / shape.angle，缺了就在首绘处抛错）——见下面的 withPolygonPose。
// 上游对 nets / tracks / zones 有自己的门禁（ibom.js:1315 与 util.js:574-581 的 in 判断），
// 不需要这边兜；font_data 只有真有文字图元时才会走到，空 drawings 到不了那条分支。
export const sanitizePcbdataForViewer = (pcbdata: unknown, fallbackTitle: string): Record<string, unknown> => {
  const raw = (typeof pcbdata === 'object' && pcbdata !== null ? pcbdata : {}) as Record<string, unknown>
  const rawMetadata = (typeof raw.metadata === 'object' && raw.metadata !== null ? raw.metadata : {}) as Record<string, unknown>
  const metadata: Record<string, unknown> = { ...rawMetadata }
  // 上游 populateMetadata 无条件渲染这四个字段：缺省成空串，「Rev: undefined」与字面量 undefined 就出不来
  for (const field of ['title', 'revision', 'company', 'date', 'variant'] as const) {
    metadata[field] = escapeDisplayText(typeof rawMetadata[field] === 'string' ? (rawMetadata[field] as string) : '')
  }
  // 模板在 #title 里先写的是板子记录的标题，上游随后会用 metadata.title 覆盖：元数据里没有标题时
  // 用记录的标题补上（上传表单不填标题时元数据里是空的，记录里存的是贴装文件名推出来的板名）
  if (metadata.title === '' && fallbackTitle) metadata.title = escapeDisplayText(fallbackTitle)

  // BOM 行分组的消毒 + 结构兜底。上游的读法：渲染行时对每组调 references.map、逐对读
  // r[0] / r[1]（ibom.js:724、:737），过滤时逐对读 ref[0] / ref[1]（ibom.js:320-331），
  // 四个列头的排序闭包取每组第一对（ibom.js:606 的 a[i][0]、:549 与 :613 的 a[0][1]）——
  // 组必须是数组、对必须是数组、组还不能是空的（空组的第一对是 undefined，点列头排序
  // 抛 TypeError）。非数组组兜成占位组、非数组的对剔除；剔空或本来为空的组补一个占位对
  // ['', -1]：位号是空串，下标 -1 不是任何真实封装（行 → 板的高亮按它查 footprints 的
  // 下标，匹配不到就不画），fields 的 '-1' 键由下面的补键循环补上，上游读得到空值
  const escapePairGroups = (rows: unknown): [string, unknown][][] =>
    Array.isArray(rows)
      ? rows.map((group) => {
          const pairs = (Array.isArray(group) ? group : [])
            .filter((pair): pair is unknown[] => Array.isArray(pair))
            .map((pair): [string, unknown] => [escapeRefText(String(pair[0] ?? '')), pair[1]])
          return pairs.length > 0 ? pairs : [['', -1]]
        })
      : []
  // 值列的消毒 + 结构兜底：fields 必须是对象、每个值是至少两列的字符串数组。上游的读法：
  // initUtils 把 fields[id] 的 Value 列交给 parseValue，第一句 val.replace 要求它是字符串
  // （util.js:213 → util.js:237）——空数组兜出来的 undefined 在这里就抛 TypeError、onload
  // 中断；BOM 行按 fields[id][field_index] 直读两列（ibom.js:737），缺列的单元格会把字面量
  // undefined 显示出去。非数组条目兜成两列空串、不足两列的补齐到模板 config.fields 的固定
  // 列序 ['Value', 'Footprint']；空串经 parseValue 返回 null，表格里显示为空
  const escapeFields = (fields: unknown): Record<string, string[]> => {
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) return {}
    const out: Record<string, string[]> = {}
    for (const [id, values] of Object.entries(fields as Record<string, unknown>)) {
      const columns = Array.isArray(values) ? values.map((value) => escapeDisplayText(String(value ?? ''))) : []
      while (columns.length < 2) columns.push('')
      out[id] = columns
    }
    return out
  }
  const rawBom = (typeof raw.bom === 'object' && raw.bom !== null ? raw.bom : {}) as Record<string, unknown>
  const bomBoth = escapePairGroups(rawBom.both)
  const bomF = escapePairGroups(rawBom.F)
  const bomB = escapePairGroups(rawBom.B)
  const bomFields = escapeFields(rawBom.fields)
  // 分组里出现过的每个下标都要有 fields 键（ibom.js:737 直读，缺键抛 TypeError）；补的是
  // 固定列序的空值，列名与次序就是模板 config.fields 的 ['Value', 'Footprint']。三个分组都
  // 要过一遍：切换左右板层（changeCanvasLayout → getBomListByLayer，ibom.js:367-369）之后
  // F / B 是被直读的分组，只在 both 里补不够；占位对的 '-1' 键也在这里补上
  for (const group of [...bomBoth, ...bomF, ...bomB]) {
    for (const pair of group) {
      bomFields[String(pair[1])] ??= ['', '']
    }
  }
  const bom: Record<string, unknown> = {
    ...rawBom,
    both: bomBoth,
    F: bomF,
    B: bomB,
    skipped: Array.isArray(rawBom.skipped) ? rawBom.skipped : [],
    fields: bomFields,
  }

  // ── 首绘要用的结构字段（位点见函数头部的清单）──
  // footprints 的元素必须是对象：populateMetadata 逐个读 mod.layer（ibom.js:911，null 在这
  // 抛 TypeError）与 mod.pads（ibom.js:916，数字与数组的 .pads 是 undefined、不可迭代），
  // 点击命中与高亮框还要读 layer 与 bbox（render.js:787-799、:329-336）。非对象条目不能
  // 丢弃——bom.F/B/both 的对、fields 的键、skipped 都按 footprints 的下标引用封装，丢一个
  // 就把后面全部错位——兜成占位封装保持下标：位号空串、按正面算、pads 与 drawings 为空
  // 数组、bbox 是 (0, 0) 起点的零尺寸框（画不出东西、命中测试落空）
  const emptyFootprint = (): Record<string, unknown> => ({
    ref: '',
    layer: 'F',
    bbox: { pos: [0, 0], angle: 0, relpos: [0, 0], size: [0, 0] },
    pads: [],
    drawings: [],
  })
  // 多边形图元补零位姿：上游 drawPolygonShape（render.js:237-238）在没有 svgpath 时直接
  // ctx.translate(...shape.pos)、rotate(-deg2rad(shape.angle))——板框 DXF 转出来的 polygon 直接给
  // 绝对坐标、不带位姿，缺 pos 时 translate 抛 TypeError（「shape.pos is not iterable」），
  // window.onload 在 initDone = true 之前中断、画布全空（演示板带板框，端到端第一次真跑就撞上）。
  // 缺 pos / angle 的 polygon 补成 pos [0, 0]、angle 0（零位姿，坐标按原样用）；已有的不动
  const withPolygonPose = (shape: unknown): unknown => {
    if (typeof shape !== 'object' || shape === null || Array.isArray(shape)) return shape
    const item = shape as Record<string, unknown>
    if (item.type !== 'polygon' || 'svgpath' in item) return shape
    if (Array.isArray(item.pos) && typeof item.angle === 'number') return shape
    return { ...item, pos: Array.isArray(item.pos) ? item.pos : [0, 0], angle: typeof item.angle === 'number' ? item.angle : 0 }
  }
  const withPolygonPoses = (list: unknown): unknown[] => (Array.isArray(list) ? list.map(withPolygonPose) : [])
  // 封装自带的图元是 { layer, drawing } 的条目：位姿补在里面的 drawing 上
  const withDrawingPose = (entry: unknown): unknown => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return entry
    const record = entry as Record<string, unknown>
    return 'drawing' in record ? { ...record, drawing: withPolygonPose(record.drawing) } : entry
  }
  const sanitizeFootprint = (value: unknown): unknown => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return emptyFootprint()
    const footprint = value as Record<string, unknown>
    return {
      ...footprint,
      pads: Array.isArray(footprint.pads) ? footprint.pads : [],
      drawings: Array.isArray(footprint.drawings) ? footprint.drawings.map(withDrawingPose) : [],
    }
  }
  const footprints = Array.isArray(raw.footprints) ? raw.footprints.map(sanitizeFootprint) : []
  const layerPair = (value: unknown): Record<string, unknown> => {
    const pair = (typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}) as Record<string, unknown>
    return { ...pair, F: withPolygonPoses(pair.F), B: withPolygonPoses(pair.B) }
  }
  const rawDrawings = typeof raw.drawings === 'object' && raw.drawings !== null && !Array.isArray(raw.drawings) ? (raw.drawings as Record<string, unknown>) : {}
  const drawings: Record<string, unknown> = {
    ...rawDrawings,
    silkscreen: layerPair(rawDrawings.silkscreen),
    fabrication: layerPair(rawDrawings.fabrication),
  }
  const numberOr = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  const rawBbox = (typeof raw.edges_bbox === 'object' && raw.edges_bbox !== null && !Array.isArray(raw.edges_bbox) ? raw.edges_bbox : {}) as Record<string, unknown>
  const edgesBbox = { minx: numberOr(rawBbox.minx), miny: numberOr(rawBbox.miny), maxx: numberOr(rawBbox.maxx), maxy: numberOr(rawBbox.maxy) }

  const nets = Array.isArray(raw.nets) ? raw.nets.map((net) => (typeof net === 'string' ? escapeDisplayText(net) : net)) : undefined

  // 上游 populateMetadata 的最后一句是 /^v\d+\.\d+/.exec(pcbdata.ibom_version)[0]（ibom.js:940-941），
  // 把取到的前缀写进页脚的 github-link。字段由上游生成器写入（v2.12.0 的 core/ibom.py:332：
  // pcbdata["ibom_version"] = config.version，version.py 的取值以 v 开头；DATAFORMAT.md 没有收录它），
  // 自己建的板由 buildPcbdata 带上；别人导出的网页可能缺这个字段，或写着不带 v 的裸版本号——
  // 那样 exec 返回 null、[0] 抛 TypeError，而这句在 window.onload 里、initDone = true 之前，
  // 抛错后首次渲染不执行、画布永远空白。这里兜底成 vendored 的版本，页面照常初始化
  const ibomVersion =
    typeof raw.ibom_version === 'string' && /^v\d+\.\d+/.test(raw.ibom_version) ? raw.ibom_version : PCBDATA_IBOM_VERSION

  return {
    ...raw,
    edges: withPolygonPoses(raw.edges),
    edges_bbox: edgesBbox,
    footprints,
    drawings,
    metadata,
    bom,
    ibom_version: ibomVersion,
    ...(nets !== undefined ? { nets } : {}),
  }
}

// 上游静态文件的地址（public/vendor/ibom-v2.12.0 原样入库，静态资源走 public/）
export const IBOM_VENDOR_BASE = '/vendor/ibom-v2.12.0'

// 我们的 overlay 样式：把上游自己的 BOM 表与左右分栏藏起来（不改上游文件），只留板子画布。
// F / FB / B 三个画布按钮与设置菜单（暗色、丝印、焊盘显隐、保存图片）照常用
const OVERLAY_CSS = `
#bomdiv { display: none !important; }
#bot .gutter { display: none !important; }
#bom-btn, #lr-btn, #tb-btn, #bom-grouped-btn, #bom-ungrouped-btn, #bom-netlist-btn { display: none !important; }
`

// 桥接脚本（静态字符串，不拼用户输入；加载在上游全部脚本之后）
const BRIDGE_JS = `
(function () {
  'use strict';
  ${REF_DECODE_JS}
  var FORWARD = 'solder:highlight';
  var REVERSE = 'solder:ibom-highlight';
  // 父页面 → 查看器：按 footprints 下标高亮（直接写上游的全局量再重画，不经隐藏的 BOM 行）
  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin) return;
    var data = event.data;
    if (!data || data.type !== FORWARD) return;
    var ids = Array.isArray(data.ids) ? data.ids.filter(function (id) { return Number.isInteger(id); }) : [];
    window.currentHighlightedRowId = null;
    window.highlightedNet = null;
    window.highlightedFootprints = ids;
    if (typeof window.drawHighlights === 'function') window.drawHighlights();
  });
  // 查看器 → 父页面：上游点击画布上的元件（或用键盘在隐藏的 BOM 行间移动）时发 HIGHLIGHT_EVENT。
  // 位号在 pcbdata 注入前做过 HTML 转义（见 sanitizePcbdataForViewer），回传父页面之前反转义回原始位号，
  // 父页面的左表与进度按原始位号匹配
  if (window.parent === window) return;
  EventHandler.registerCallback(IBOM_EVENT_TYPES.HIGHLIGHT_EVENT, function (event) {
    var refs = (((event || {}).args || {}).refs || []).map(function (item) { return decodeRefText(String(item[0])); });
    if (refs.length === 0) return;
    window.parent.postMessage({ type: REVERSE, refs: refs }, window.location.origin);
  });
})();
`

// 页面骨架沿用上游 ibom.html 的元素与 id（ibom.js / render.js / util.js 按这些 id 找元素；
// 全部 id 缺一不可——window.onload 里任何一个 getElementById 取到 null 都会让整页初始化中断）。
// 标题等元数据在服务端用 escapeHtml 转义后写进占位文字
export const renderViewerHtml = ({ pcbdata, dark, title }: ViewerTemplateInput): string => {
  const safeTitle = escapeHtml(title || 'AutoBOM')
  const pcbdataJson = escapeJsonForScript(JSON.stringify(sanitizePcbdataForViewer(pcbdata, title || 'AutoBOM')))
  const config = {
    dark_mode: dark,
    show_pads: true,
    show_fabrication: true,
    show_silkscreen: true,
    highlight_pin1: 'none',
    redraw_on_drag: true,
    highlight_row_on_click: true,
    board_rotation: 0,
    checkboxes: '',
    bom_view: 'left-right',
    layer_view: 'FB',
    fields: ['Value', 'Footprint'],
    extra_fields: [],
  }
  const configJson = escapeJsonForScript(JSON.stringify(config))
  const script = (name: string) => `<script src="${IBOM_VENDOR_BASE}/${name}"></script>`
  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeTitle}</title>
<link rel="stylesheet" href="${IBOM_VENDOR_BASE}/ibom.css">
<style>${OVERLAY_CSS}</style>
<script>var config = ${configJson};</script>
<script>var pcbdata = ${pcbdataJson};</script>
${script('split.js')}
${script('lz-string.js')}
${script('pep.js')}
${script('util.js')}
${script('render.js')}
${script('table-util.js')}
${script('ibom.js')}
</head>
<body>
<div id="topmostdiv" class="topmostdiv">
  <div id="top">
    <div id="fileinfodiv">
      <table class="fileinfo">
        <tbody>
          <tr>
            <td id="board-info">
              <div id="title" class="title metadata-field">${safeTitle}</div>
              <div id="company" class="metadata-field"></div>
            </td>
            <td id="revision-info">
              <div id="revision" class="title metadata-field"></div>
              <div id="filedate" class="metadata-field"></div>
            </td>
            <td id="variant" class="title metadata-field" hidden></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div id="bomcontrols">
      <div class="hideonprint menu">
        <button class="menubtn"></button>
        <div class="menu-content">
          <label class="menu-label menu-label-top" style="width: calc(50% - 18px)">
            <input id="darkmodeCheckbox" type="checkbox" onchange="setDarkMode(this.checked)">
            Dark mode
          </label><!-- This comment eats space! All of it!
          --><label class="menu-label menu-label-top" style="width: calc(50% - 17px); border-left: 0;">
            <input id="fullscreenCheckbox" type="checkbox" onchange="setFullscreen(this.checked)">
            Full Screen
          </label>
          <label class="menu-label" style="width: calc(50% - 18px)">
            <input id="fabricationCheckbox" type="checkbox" checked onchange="fabricationVisible(this.checked)">
            Fab layer
          </label><!-- This comment eats space! All of it!
          --><label class="menu-label menu-label-top" style="width: calc(50% - 17px); border-left: 0;">
            <input id="silkscreenCheckbox" type="checkbox" checked onchange="silkscreenVisible(this.checked)">
            Silkscreen
          </label>
          <label class="menu-label" style="width: calc(50% - 18px)">
            <input id="referencesCheckbox" type="checkbox" checked onchange="referencesVisible(this.checked)">
            References
          </label><!-- This comment eats space! All of it!
          --><label class="menu-label" style="width: calc(50% - 17px); border-left: 0;">
            <input id="valuesCheckbox" type="checkbox" checked onchange="valuesVisible(this.checked)">
            Values
          </label>
          <div id="tracksAndZonesCheckboxes">
            <label class="menu-label" style="width: calc(50% - 18px)">
              <input id="tracksCheckbox" type="checkbox" checked onchange="tracksVisible(this.checked)">
              Tracks
            </label><!-- This comment eats space! All of it!
            --><label class="menu-label" style="width: calc(50% - 17px); border-left: 0;">
              <input id="zonesCheckbox" type="checkbox" checked onchange="zonesVisible(this.checked)">
              Zones
            </label>
          </div>
          <label class="menu-label" style="width: calc(50% - 18px)">
            <input id="padsCheckbox" type="checkbox" checked onchange="padsVisible(this.checked)">
            Pads
          </label><!-- This comment eats space! All of it!
          --><label class="menu-label" style="width: calc(50% - 17px); border-left: 0;">
            <input id="dnpOutlineCheckbox" type="checkbox" checked onchange="dnpOutline(this.checked)">
            DNP outlined
          </label>
          <label class="menu-label">
            <input id="highlightRowOnClickCheckbox" type="checkbox" checked onchange="setHighlightRowOnClick(this.checked)">
            Highlight row on click
          </label>
          <label class="menu-label">
            <input id="dragCheckbox" type="checkbox" checked onchange="setRedrawOnDrag(this.checked)">
            Continuous redraw on drag
          </label>
          <label class="menu-label">
            Highlight first pin
            <form id="highlightpin1">
              <div class="flexbox">
                <label>
                  <input type="radio" name="highlightpin1" value="none" onchange="setHighlightPin1('none')">
                  None
                </label>
                <label>
                  <input type="radio" name="highlightpin1" value="all" onchange="setHighlightPin1('all')">
                  All
                </label>
                <label>
                  <input type="radio" name="highlightpin1" value="selected" onchange="setHighlightPin1('selected')">
                  Selected
                </label>
              </div>
            </form>
          </label>
          <label class="menu-label">
            <span>Board rotation</span>
            <span style="float: right"><span id="rotationDegree">0</span>&#176;</span>
            <input id="boardRotation" type="range" min="-36" max="36" value="0" class="slider" oninput="setBoardRotation(this.value)">
          </label>
          <label class="menu-label">
            <input id="offsetBackRotationCheckbox" type="checkbox" onchange="setOffsetBackRotation(this.checked)">
            Offset back rotation
          </label>
          <label class="menu-label">
            <div style="margin-left: 5px">Bom checkboxes</div>
            <input id="bomCheckboxes" class="menu-textbox" type=text
                   oninput="setBomCheckboxes(this.value)">
          </label>
          <label class="menu-label">
            <div style="margin-left: 5px">Mark when checked</div>
            <div id="markWhenCheckedContainer"></div>
          </label>
          <label class="menu-label">
            <span class="shameless-plug">
              <span>Created using</span>
              <a id="github-link" target="blank" href="https://github.com/openscopeproject/InteractiveHtmlBom">InteractiveHtmlBom</a>
            </span>
          </label>
        </div>
      </div>
      <div class="button-container hideonprint">
        <button id="fl-btn" class="left-most-button" onclick="changeCanvasLayout('F')"
                title="Front only">F
        </button>
        <button id="fb-btn" class="middle-button" onclick="changeCanvasLayout('FB')"
                title="Front and Back">FB
        </button>
        <button id="bl-btn" class="right-most-button" onclick="changeCanvasLayout('B')"
                title="Back only">B
        </button>
      </div>
      <div class="button-container hideonprint">
        <button id="bom-btn" class="left-most-button" onclick="changeBomLayout('bom-only')"
                title="BOM only"></button>
        <button id="lr-btn" class="middle-button" onclick="changeBomLayout('left-right')"
                title="BOM left, drawings right"></button>
        <button id="tb-btn" class="right-most-button" onclick="changeBomLayout('top-bottom')"
                title="BOM top, drawings bot"></button>
      </div>
      <div class="button-container hideonprint">
        <button id="bom-grouped-btn" class="left-most-button" onclick="changeBomMode('grouped')"
                title="Grouped BOM"></button>
        <button id="bom-ungrouped-btn" class="middle-button" onclick="changeBomMode('ungrouped')"
                title="Ungrouped BOM"></button>
        <button id="bom-netlist-btn" class="right-most-button" onclick="changeBomMode('netlist')"
                title="Netlist"></button>
      </div>
      <div class="hideonprint menu">
        <button class="statsbtn"></button>
        <div class="menu-content">
          <table class="stats">
            <tbody>
              <tr>
                <td width="40%">Board stats</td>
                <td>Front</td>
                <td>Back</td>
                <td>Total</td>
              </tr>
              <tr>
                <td>Components</td>
                <td id="stats-components-front">~</td>
                <td id="stats-components-back">~</td>
                <td id="stats-components-total">~</td>
              </tr>
              <tr>
                <td>Groups</td>
                <td id="stats-groups-front">~</td>
                <td id="stats-groups-back">~</td>
                <td id="stats-groups-total">~</td>
              </tr>
              <tr>
                <td>SMD pads</td>
                <td id="stats-smd-pads-front">~</td>
                <td id="stats-smd-pads-back">~</td>
                <td id="stats-smd-pads-total">~</td>
              </tr>
              <tr>
                <td>TH pads</td>
                <td colspan=3 id="stats-th-pads">~</td>
              </tr>
            </tbody>
          </table>
          <table class="stats">
            <col width="40%"/><col />
            <tbody id="checkbox-stats">
              <tr>
                <td colspan=2 style="border-top: 0">Checkboxes</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="hideonprint menu">
        <button class="iobtn"></button>
        <div class="menu-content">
          <div class="menu-label menu-label-top">
            <div style="margin-left: 5px;">Save board image</div>
            <div class="flexbox">
              <input id="render-save-width" class="menu-textbox" type="text" value="1000" placeholder="Width"
                  style="flex-grow: 1; width: 50px;" oninput="validateSaveImgDimension(this)">
              <span>X</span>
              <input id="render-save-height" class="menu-textbox" type="text" value="1000" placeholder="Height"
                  style="flex-grow: 1; width: 50px;" oninput="validateSaveImgDimension(this)">
            </div>
            <label>
              <input id="render-save-transparent" type="checkbox">
              Transparent background
            </label>
            <div class="flexbox">
              <button class="savebtn" onclick="saveImage('F')">Front</button>
              <button class="savebtn" onclick="saveImage('B')">Back</button>
            </div>
          </div>
          <div class="menu-label">
            <span style="margin-left: 5px;">Config and checkbox state</span>
            <div class="flexbox">
              <button class="savebtn" onclick="saveSettings()">Export</button>
              <button class="savebtn" onclick="loadSettings()">Import</button>
              <button class="savebtn" onclick="resetSettings()">Reset</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div id="topdivider">
    <div class="hideonprint">
      <div id="toptoggle" onclick="topToggle()">︽</div>
    </div>
  </div>
  <div id="bot" class="split" style="flex: 1 1">
    <div id="bomdiv" class="split split-horizontal">
      <div class="search-row">
        <input id="reflookup" class="textbox searchbox reflookup hideonprint" type="text" placeholder="Ref lookup"
               oninput="updateRefLookup(this.value)">
        <input id="filter" class="textbox searchbox filter hideonprint" type="text" placeholder="Filter"
               oninput="updateFilter(this.value)">
        <input id="qty-multiplier" class="textbox searchbox qty-multiplier hideonprint" type="number" min="1" step="1" value="1"
               autocomplete="off" title="Quantity multiplier (number of boards)"
               oninput="updateQtyMultiplier(this.value)">
        <div class="button-container hideonprint" style="margin: 0;">
          <button id="copy" title="Copy bom table to clipboard"
               onclick="saveBomTable('clipboard')"></button>
        </div>
      </div>
      <div id="dbg"></div>
      <table class="bom" id="bomtable">
        <thead id="bomhead">
        </thead>
        <tbody id="bombody">
        </tbody>
      </table>
    </div>
    <div id="canvasdiv" class="split split-horizontal">
      <div id="frontcanvas" class="split" touch-action="none" style="overflow: hidden">
        <div style="position: relative; width: 100%; height: 100%;">
          <canvas id="F_bg" style="position: absolute; left: 0; top: 0; z-index: 0;"></canvas>
          <canvas id="F_fab" style="position: absolute; left: 0; top: 0; z-index: 1;"></canvas>
          <canvas id="F_slk" style="position: absolute; left: 0; top: 0; z-index: 2;"></canvas>
          <canvas id="F_hl" style="position: absolute; left: 0; top: 0; z-index: 3;"></canvas>
        </div>
      </div>
      <div id="backcanvas" class="split" touch-action="none" style="overflow: hidden">
        <div style="position: relative; width: 100%; height: 100%;">
          <canvas id="B_bg" style="position: absolute; left: 0; top: 0; z-index: 0;"></canvas>
          <canvas id="B_fab" style="position: absolute; left: 0; top: 0; z-index: 1;"></canvas>
          <canvas id="B_slk" style="position: absolute; left: 0; top: 0; z-index: 2;"></canvas>
          <canvas id="B_hl" style="position: absolute; left: 0; top: 0; z-index: 3;"></canvas>
        </div>
      </div>
    </div>
  </div>
</div>
<script>${BRIDGE_JS}</script>
</body>
</html>
`
}
