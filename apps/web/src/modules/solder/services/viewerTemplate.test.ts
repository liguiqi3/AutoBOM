import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { escapeJsonForScript, IBOM_VENDOR_BASE, REF_DECODE_JS, renderViewerHtml, sanitizePcbdataForViewer, VIEWER_CSP } from './viewerTemplate'

// 查看器模板的守护：JSON 注入的转义（</script> 逃逸不了）、脚本的加载顺序、配置注入与标题转义。
// 反向验证的锚点：不转义 `<` 时，数据里的 </script><script>… 确实能把脚本标签提前闭合（下面的第一组断言写的就是这个事实）

const maliciousPcbdata = {
  edges_bbox: { minx: 0, miny: 0, maxx: 1, maxy: 1 },
  edges: [],
  // 消毒不碰 footprints[].ref（画在 canvas 上、原样进 JSON）：JSON 层的 `</script>` 逃逸验证就压在它身上
  footprints: [{ ref: '</script><script>alert(1)</script><script>', center: [0, 0], layer: 'F', bbox: { pos: [0, 0], angle: 0, relpos: [0, 0], size: [2, 2] } }],
  bom: { both: [], F: [], B: [], skipped: [], fields: {} },
  metadata: { title: '</script><script>alert(1)</script><script>' },
}

describe('JSON 注入的转义', () => {
  it('把 `<` 转成 \\u003c，`</script>` 逃逸不出去', () => {
    const html = renderViewerHtml({ pcbdata: maliciousPcbdata, dark: false, title: 'T' })
    // 页面里的 script 标签数量固定（上游文件 + 配置 + 桥接），数据里的标签不算
    const scriptTags = html.match(/<script/g)?.length ?? 0
    expect(scriptTags).toBe(10)
    expect(html).not.toContain('</script><script>alert(1)')
    // `<` 被转义（`>` 不在转义范围）：数据里那条 `</script>`（footprints[].ref 原样进 JSON）出来时是 `\u003c/script>`
    expect(html).toContain('\\u003c/script>\\u003cscript>alert(1)')
  })

  it('U+2028 / U+2029 也转义成注释安全的写法', () => {
    expect(escapeJsonForScript('ab')).toBe('ab')
    expect(escapeJsonForScript('ab'.replace('', '\u2028'))).toContain('\\u2028')
    expect(escapeJsonForScript('\u2029')).toBe('\\u2029')
  })

  it('标题按 HTML 转义，注入不了标签', () => {
    const html = renderViewerHtml({ pcbdata: {}, dark: false, title: '<img src=x onerror=alert(1)>' })
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x')
  })
})

// 反向验证的锚点：上游 ibom.js 把这些字段原样写进 innerHTML（ibom.js:895-898 与 BOM 行渲染），
// 不消毒时数据里的 <img onerror=…> 会被浏览器当元素解析、onerror 照样触发（display:none 的容器里也一样）。
// 下面的用例写的就是「消毒之后这些内容只剩文字」
describe('会进 innerHTML 的字段先消毒', () => {
  // 各路注入点各给一份带 <img onerror>、<script>、双引号与单引号的恶意输入
  const evil = '<img src=x onerror=alert(1)><script>alert("x")</script>"q"\'a\''
  const hostilePcbdata = {
    edges_bbox: { minx: 0, miny: 0, maxx: 1, maxy: 1 },
    edges: [],
    footprints: [{ ref: 'R1', center: [0, 0], layer: 'F', bbox: { pos: [0, 0], angle: 0, relpos: [0, 0], size: [2, 2] } }],
    bom: {
      both: [[['<img/src=x/onerror=alert(1)>', 0]]],
      F: [],
      B: [],
      skipped: [],
      fields: { 0: [`<img src=x onerror=alert(1)>`, `<script>alert('v')</script>`] },
      skippedRefs: ['<b>only</b>'],
    },
    metadata: { title: evil, revision: '"onload="x', company: `<script>alert('c')</script>`, date: `" onmouseover="alert(1)` },
  }
  const html = renderViewerHtml({ pcbdata: hostilePcbdata, dark: false, title: '板' })

  it('metadata 的标题 / 版本 / 公司 / 日期只剩文字：页面里没有 img onerror、script 标签或裸引号属性', () => {
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&lt;script&gt;alert(&#39;c&#39;)&lt;/script&gt;')
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('<img/src=x')
    expect(html).not.toContain('<script>alert')
    // 脚本标签数量固定（上游 7 个 + 配置 + pcbdata + 桥接），数据里的标签不算
    expect((html.match(/<script/g) ?? []).length).toBe(10)
  })

  it('BOM 的值 / 封装与位号也只剩文字；匹配用的下标原样保留', () => {
    // 值列（bom.fields）与位号列（bom.both 的位号名）都转义了
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&lt;img/src=x/onerror=alert(1)&gt;')
    expect(html).not.toContain('<img/src=x')
    // 分组里的 footprints 下标是数字，消毒不动它（行 → 板的高亮按它走）
    const sanitized = sanitizePcbdataForViewer(hostilePcbdata, '板') as {
      bom: { both: Array<Array<[string, number]>> }
      footprints: Array<{ ref: string }>
      metadata: Record<string, string>
    }
    expect(sanitized.bom.both).toEqual([[['&lt;img/src=x/onerror=alert(1)&gt;', 0]]])
    // footprints[].ref 原样保留（画在 canvas 上，不进 innerHTML；父页面按原始位号匹配）；
    // 首绘要用的 pads / drawings 结构字段补成了空数组（输入里没有这两样）
    expect(sanitized.footprints).toEqual(
      hostilePcbdata.footprints.map((footprint) => ({ ...footprint, pads: [], drawings: [] })),
    )
  })

  it('长得像 URL 的字段值在注入的 JSON 里引号是实体形态：上游运行时拼 `<a href="${item}">` 时属性断不开', () => {
    const urlPcbdata = {
      metadata: {},
      bom: { both: [], F: [], B: [], skipped: [], fields: { 0: ['https://x/"onmouseover="alert(1)'] } },
    }
    const urlHtml = renderViewerHtml({ pcbdata: urlPcbdata, dark: false, title: 'T' })
    // `<a href="…">` 是上游 ibom.js 在浏览器运行时才拼的，服务端模板里只有这份 JSON：
    // 值里的 `"` 出来时必须是 `&quot;`（真去点开链接的行为由端到端用例在浏览器里验）
    expect(urlHtml).toContain('"https://x/&quot;onmouseover=&quot;alert(1)"')
    // 属性断不开：页面上没有裸写的 onmouseover=" 属性值边界
    expect(urlHtml).not.toContain('"onmouseover=')
  })

  it('metadata 里没有标题时用板子记录的标题补上（上游会无条件覆盖 #title）', () => {
    const bare = renderViewerHtml({ pcbdata: { metadata: {} }, dark: false, title: '记录标题 <b>x</b>' })
    expect(bare).toContain('<div id="title" class="title metadata-field">记录标题 &lt;b&gt;x&lt;/b&gt;</div>')
    // 注进 pcbdata 脚本的元数据标题也补上了同一份（转义后的写法）
    expect(bare).toContain('"title":"记录标题 &lt;b&gt;x&lt;/b&gt;"')
  })

  it('控制字符在显示字段里去掉（位号除外）', () => {
    const sanitized = sanitizePcbdataForViewer({ metadata: { company: 'a\u0000b\u0007c\nd' }, bom: { both: [[['R\u00021\u0003x', 0]]] } }, '') as {
      metadata: Record<string, string>
      bom: { both: Array<Array<[string, number]>> }
    }
    expect(sanitized.metadata.company).toBe('abc\nd')
    // 位号原样保留（含控制字符）：桥接脚本反转义后要和父页面存的原始位号逐字符一致
    expect(sanitized.bom.both).toEqual([[['R\u00021\u0003x', 0]]])
  })

  it('桥接脚本的反转义与位号的转义严格成对：任意字符串还原后逐字节相等（父页面按原始位号匹配）', () => {
    const decodeRefText = new Function(`${REF_DECODE_JS}\nreturn decodeRefText`)() as (text: string) => string
    const samples = ['R1', '<img/src=x/onerror=alert(1)>', 'C3&R7', 'R&D&#39;<b>', 'U1&apos;2', '&&amp;&lt;&gt;&quot;&#39;', '中文位号 R1']
    const sanitized = sanitizePcbdataForViewer({ bom: { both: samples.map((ref) => [[ref, 0]]) } }, '') as {
      bom: { both: Array<Array<[string, number]>> }
    }
    samples.forEach((sample, index) => {
      expect(decodeRefText(sanitized.bom.both[index][0][0])).toBe(sample)
    })
    // 桥接脚本确实带上了这份反转义，并且回传前对位号调用了它
    expect(html).toContain(REF_DECODE_JS)
    expect(html).toContain('decodeRefText(String(item[0]))')
  })
})

describe('ibom_version：上游页脚要用的版本串', () => {
  // 上游 populateMetadata 的最后一句（ibom.js:940-941）是 /^v\d+\.\d+/.exec(pcbdata.ibom_version)[0]，
  // 而这句在 window.onload 里、initDone = true 之前——取不到会抛 TypeError，首次渲染不执行、
  // 画布永远空白。这里钉住消毒层的兜底：自己建的板由 buildPcbdata 带上字段（导入器的用例钉），
  // 别人导出的网页缺字段或版本串格式不合时，页面也要照常初始化
  it('别人页面自带的合法版本串原样保留', () => {
    const sanitized = sanitizePcbdataForViewer({ ibom_version: 'v2.11.0' }, '') as { ibom_version: string }
    expect(sanitized.ibom_version).toBe('v2.11.0')
  })

  it('反例：缺字段、裸版本号、格式不合、非字符串都兜底成 vendored 的版本', () => {
    for (const bad of [{}, { ibom_version: '2.12.0' }, { ibom_version: 'v' }, { ibom_version: 'v2' }, { ibom_version: 2.12 }, { ibom_version: null }]) {
      const sanitized = sanitizePcbdataForViewer(bad, '') as { ibom_version: string }
      expect(sanitized.ibom_version, JSON.stringify(bad)).toBe('v2.12.0')
    }
  })

  it('渲染出的页面里 pcbdata 带着兜底后的版本串', () => {
    const html = renderViewerHtml({ pcbdata: {}, dark: false, title: 'T' })
    expect(html).toContain('"ibom_version":"v2.12.0"')
  })
})

describe('首绘要用的结构字段：消毒后对任何输入都齐备', () => {
  // 上游初始化与首次绘制路径上无保护读取的字段（v2.12.0 vendor，位点见 sanitizePcbdataForViewer
  // 头部的清单）。自建板由 buildPcbdata 显式产出（导入器的用例钉住产出侧），这里再用仓库里的
  // 自建板夹具跑一遍兜底，把上游初始化会读的每个字段钉一遍；再给缺字段的退化输入写反例——
  // 兜底之前缺、兜底之后有。缺了这些字段，查看器的 onload 或首次绘制抛 TypeError、画布空白。
  // 夹具按 process.cwd()（vitest 的运行根 apps/web）定位：jsdom 环境下 import.meta.url 不是
  // file: 协议，fileURLToPath 会抛 TypeError，wiredText.test.ts 用的是同一套 cwd 定位
  const fixtureBoard = JSON.parse(
    readFileSync(resolve(process.cwd(), '../../packages/importers/src/solder/fixtures/expected/pcbdata.json'), 'utf8'),
  ) as { pcbdata: Record<string, unknown> }

  type SanitizedBoard = {
    metadata: Record<string, unknown>
    ibom_version: string
    footprints: Array<{ ref: string; pads: unknown[]; drawings: unknown[] }>
    edges: unknown[]
    edges_bbox: { minx: number; miny: number; maxx: number; maxy: number }
    drawings: Record<string, { F: unknown[]; B: unknown[] }>
    bom: {
      both: Array<Array<[string, number]>>
      F: unknown[]
      B: unknown[]
      skipped: unknown[]
      fields: Record<string, string[]>
    }
  }

  it('自建板夹具兜底之后，上游初始化路径会读的每个字段都存在且类型正确', () => {
    const sanitized = sanitizePcbdataForViewer(fixtureBoard.pcbdata, 'Example Demo Board') as unknown as SanitizedBoard
    // metadata 五字段与 ibom_version：util.js:3-4、ibom.js:895-898 与 ibom.js:940-941
    for (const field of ['title', 'revision', 'company', 'date']) {
      expect(typeof sanitized.metadata[field], `metadata.${field} 应当是字符串`).toBe('string')
    }
    expect(sanitized.ibom_version).toMatch(/^v\d+\.\d+/)
    // footprints 与每个封装的 pads / drawings：ibom.js:908/916、render.js:345/353
    expect(Array.isArray(sanitized.footprints)).toBe(true)
    expect(sanitized.footprints.length).toBeGreaterThan(0)
    for (const footprint of sanitized.footprints) {
      expect(Array.isArray(footprint.pads), `${footprint.ref} 的 pads 应当是数组`).toBe(true)
      expect(Array.isArray(footprint.drawings), `${footprint.ref} 的 drawings 应当是数组`).toBe(true)
    }
    // edges 与 edges_bbox：render.js:372 与 render.js:638；edges 里的 polygon 还要带位姿（render.js:237-238）
    expect(Array.isArray(sanitized.edges)).toBe(true)
    for (const edge of sanitized.edges as Array<Record<string, unknown>>) {
      if (edge.type === 'polygon' && !('svgpath' in edge)) {
        expect(Array.isArray(edge.pos), 'polygon 的 pos 应当是数组（render.js:238 translate(...shape.pos)）').toBe(true)
        expect(typeof edge.angle, 'polygon 的 angle 应当是数字').toBe('number')
      }
    }
    for (const key of ['minx', 'miny', 'maxx', 'maxy'] as const) {
      expect(typeof sanitized.edges_bbox[key], `edges_bbox.${key} 应当是数字`).toBe('number')
      expect(Number.isFinite(sanitized.edges_bbox[key])).toBe(true)
    }
    // bom 行与 skipped：ibom.js:909/932-934、util.js:210
    for (const key of ['both', 'F', 'B', 'skipped'] as const) {
      expect(Array.isArray(sanitized.bom[key]), `bom.${key} 应当是数组`).toBe(true)
    }
    // bom.fields：util.js:211-213 与 ibom.js:737——对象、每个值是至少两列的字符串数组、
    // 分组里出现过的每个下标都有键
    for (const group of sanitized.bom.both) {
      for (const pair of group) {
        const id = String(pair[1])
        expect(Array.isArray(sanitized.bom.fields[id]), `fields[${id}] 应当是数组`).toBe(true)
        expect(sanitized.bom.fields[id].length, `fields[${id}] 至少两列（ibom.js:737 直读 [0] 与 [1]）`).toBeGreaterThanOrEqual(2)
        for (const value of sanitized.bom.fields[id]) expect(typeof value).toBe('string')
      }
    }
    // 顶层 drawings：render.js:413（silkscreen / fabrication 的 F、B 四组）
    for (const layer of ['silkscreen', 'fabrication']) {
      expect(Array.isArray(sanitized.drawings[layer].F), `drawings.${layer}.F 应当是数组`).toBe(true)
      expect(Array.isArray(sanitized.drawings[layer].B), `drawings.${layer}.B 应当是数组`).toBe(true)
    }
  })

  it('polygon 图元没有位姿时补零位姿（板框 DXF 的 polygon 直接给绝对坐标；缺 pos 时 drawPolygonShape 抛 TypeError）', () => {
    const bare = { type: 'polygon', width: 0.15, polygons: [[[0, 0], [10, 0], [10, 10]]] }
    const sanitized = sanitizePcbdataForViewer(
      {
        edges: [bare],
        drawings: { silkscreen: { F: [bare], B: [] }, fabrication: { F: [], B: [] } },
        footprints: [{ ref: 'R1', layer: 'F', pads: [], drawings: [{ layer: 'F', drawing: bare }] }],
      },
      '',
    ) as unknown as SanitizedBoard
    expect(sanitized.edges[0]).toMatchObject({ pos: [0, 0], angle: 0 })
    expect(sanitized.drawings.silkscreen.F[0]).toMatchObject({ pos: [0, 0], angle: 0 })
    expect((sanitized.footprints[0].drawings[0] as { drawing: unknown }).drawing).toMatchObject({ pos: [0, 0], angle: 0 })
    // 已带位姿的 polygon 原样保留；别的图元（segment 等）不动
    const posed = { type: 'polygon', pos: [5, 6], angle: 90, width: 0.1, polygons: [[[0, 0]]] }
    const segment = { type: 'segment', start: [0, 0], end: [1, 1], width: 0.1 }
    const kept = sanitizePcbdataForViewer({ edges: [posed, segment] }, '') as unknown as SanitizedBoard
    expect(kept.edges[0]).toEqual(posed)
    expect(kept.edges[1]).toEqual(segment)
  })

  it('反例：缺这些字段的退化输入，兜底之前缺、兜底之后有', () => {
    const degraded = {
      metadata: {},
      footprints: [{ ref: 'R1', center: [0, 0], layer: 'F', bbox: { pos: [0, 0], angle: 0, relpos: [0, 0], size: [2, 2] } }],
      bom: { both: [[['R1', 0]]] },
    }
    const degradedRecord = degraded as unknown as {
      drawings?: unknown
      edges?: unknown
      edges_bbox?: unknown
      footprints: Array<Record<string, unknown>>
      bom: Record<string, unknown>
    }
    // 兜底之前：首绘要用的字段一样都不在
    expect(degradedRecord.drawings).toBeUndefined()
    expect(degradedRecord.edges).toBeUndefined()
    expect(degradedRecord.edges_bbox).toBeUndefined()
    expect(degradedRecord.footprints[0].pads).toBeUndefined()
    expect(degradedRecord.footprints[0].drawings).toBeUndefined()
    expect(degradedRecord.bom.fields).toBeUndefined()
    expect(degradedRecord.bom.skipped).toBeUndefined()

    const sanitized = sanitizePcbdataForViewer(degraded, '退化输入') as unknown as SanitizedBoard
    expect(sanitized.footprints[0]).toMatchObject({ pads: [], drawings: [] })
    expect(sanitized.edges).toEqual([])
    expect(sanitized.edges_bbox).toEqual({ minx: 0, miny: 0, maxx: 0, maxy: 0 })
    expect(sanitized.drawings).toEqual({ silkscreen: { F: [], B: [] }, fabrication: { F: [], B: [] } })
    expect(sanitized.bom.skipped).toEqual([])
    // 分组里出现过的下标补上固定列序的空值（列名与次序就是模板 config.fields 的 ['Value', 'Footprint']）
    expect(sanitized.bom.fields).toEqual({ 0: ['', ''] })
    // 元数据里没有标题时用板子记录的标题补上（这条兜底不回归）
    expect(sanitized.metadata.title).toBe('退化输入')
  })

  // 元素级坏值输入的输出类型：每个键与元素都按上游读得通的形状声明
  type MessyBoard = {
    edges: unknown[]
    edges_bbox: Record<string, number>
    footprints: Array<Record<string, unknown>>
    drawings: Record<string, Record<string, unknown>>
    bom: { both: unknown[][]; F: unknown[][]; B: unknown[][]; skipped: unknown[]; fields: Record<string, string[]> }
  }

  it('形状不对的输入兜成上游要的类型，不抛错', () => {
    const messy = sanitizePcbdataForViewer(
      {
        edges: 'not-an-array',
        edges_bbox: { minx: 'x', maxx: null },
        footprints: [{ ref: 'R1', pads: 'nope', drawings: 42 }, null, 5],
        drawings: { silkscreen: { F: 'nope' }, fabrication: null },
        bom: {
          both: ['nope', [5], [['R1', 0], null, ['R2', 1]]],
          F: [[['R9', 7]]],
          B: 3,
          skipped: 'nope',
          fields: { 0: 'nope', 1: [], 2: ['only-one'] },
        },
      },
      '',
    ) as unknown as MessyBoard
    expect(messy.edges).toEqual([])
    expect(messy.edges_bbox).toEqual({ minx: 0, miny: 0, maxx: 0, maxy: 0 })
    expect(messy.drawings.silkscreen).toEqual({ F: [], B: [] })
    expect(messy.drawings.fabrication).toEqual({ F: [], B: [] })
    expect(messy.bom.skipped).toEqual([])
    // 结构对的封装补齐 pads / drawings；null / 数字等非对象条目兜成占位封装——不能丢弃：
    // 分组对、fields 键与 skipped 都按 footprints 的下标引用封装，丢一个就把后面全部错位
    expect(messy.footprints[0]).toMatchObject({ ref: 'R1', pads: [], drawings: [] })
    const stubFootprint = { ref: '', layer: 'F', bbox: { pos: [0, 0], angle: 0, relpos: [0, 0], size: [0, 0] }, pads: [], drawings: [] }
    expect(messy.footprints[1]).toEqual(stubFootprint)
    expect(messy.footprints[2]).toEqual(stubFootprint)
    // 元素级核对（位点见 sanitizePcbdataForViewer 头部清单）：每个封装元素是对象、pads 与
    // drawings 是数组（ibom.js:911/:916、render.js:345/:353）——占位封装的 layer 与 bbox
    // 由上面的占位封装断言钉住；真实封装条目保留用户数据，layer / bbox 这里不深检
    for (const [index, footprint] of messy.footprints.entries()) {
      expect(typeof footprint, `footprints[${index}] 应当是对象`).toBe('object')
      expect(footprint, `footprints[${index}] 不应当是 null`).not.toBeNull()
      expect(Array.isArray(footprint.pads), `footprints[${index}].pads 应当是数组`).toBe(true)
      expect(Array.isArray(footprint.drawings), `footprints[${index}].drawings 应当是数组`).toBe(true)
    }
    // 每个分组是非空的对数组、每对的位号是字符串（ibom.js:724/:737 与列头排序闭包
    // ibom.js:549/:606/:613 都按每组第一对直读）
    for (const key of ['both', 'F', 'B'] as const) {
      for (const [g, group] of messy.bom[key].entries()) {
        expect(Array.isArray(group), `bom.${key}[${g}] 应当是数组`).toBe(true)
        expect(group.length, `bom.${key}[${g}] 不能是空组（列头排序闭包读每组第一对）`).toBeGreaterThan(0)
        for (const pair of group) {
          expect(Array.isArray(pair), `bom.${key}[${g}] 的元素应当是数组`).toBe(true)
          expect(typeof (pair as unknown[])[0], `bom.${key}[${g}] 对的位号应当是字符串`).toBe('string')
        }
      }
    }
    // fields 每个条目至少两列、前两列都是字符串（util.js:213 → :237 与 ibom.js:737）
    for (const [id, values] of Object.entries(messy.bom.fields)) {
      expect(Array.isArray(values), `fields[${id}] 应当是数组`).toBe(true)
      expect(values.length, `fields[${id}] 至少两列（ibom.js:737 直读 [0] 与 [1]）`).toBeGreaterThanOrEqual(2)
      expect(typeof values[0], `fields[${id}][0] 应当是字符串（parseValue 的 val.replace，util.js:237）`).toBe('string')
      expect(typeof values[1], `fields[${id}][1] 应当是字符串`).toBe('string')
    }
    // 非数组的 fields 条目兜成两列空串、空数组补齐两列、短数组补齐到固定列序；非数组的组与
    // 非数组的对剔掉、组兜成占位对 ['', -1]，组的次序保持；三个分组（F 的 7、占位对的 -1）
    // 引用的下标都补出 fields 键
    expect(messy.bom.fields).toEqual({ 0: ['', ''], 1: ['', ''], 2: ['only-one', ''], 7: ['', ''], '-1': ['', ''] })
    expect(messy.bom.both).toEqual([[['', -1]], [['', -1]], [['R1', 0], ['R2', 1]]])
    expect(messy.bom.F).toEqual([[['R9', 7]]])
    expect(messy.bom.B).toEqual([])
  })

  it('反例：兜底之前会让上游初始化崩溃的元素级坏值，兜底之后每个元素都是对象 / 字符串 / 数组', () => {
    // 兜底之前这几种坏值都会让上游崩：footprints 里的 null 与数字让 populateMetadata 的
    // mod.layer（ibom.js:911）与 mod.pads（ibom.js:916）抛 TypeError；fields 的空数组让
    // initUtils 的 parseValue(fields[id][0])（util.js:213）在第一句 val.replace（util.js:237）
    // 抛 TypeError、onload 中断、画布空白；分组里的非数组组让 populateBomBody 的
    // references.map（ibom.js:724）抛 TypeError，非数组对与缺下标的半对让
    // fields[id][field_index] 直读（ibom.js:737）抛 TypeError。
    // 消毒之后这些坏值全部变成上游读得通的形状，下面逐元素断言
    const sanitized = sanitizePcbdataForViewer(
      {
        footprints: [null, 5],
        bom: {
          both: ['nope', [7], [['R1']]],
          fields: { 0: [] },
        },
      },
      '',
    ) as unknown as MessyBoard
    expect(sanitized.footprints).toHaveLength(2)
    for (const footprint of sanitized.footprints) {
      expect(typeof footprint).toBe('object')
      expect(footprint).not.toBeNull()
      expect(Array.isArray(footprint.pads)).toBe(true)
      expect(Array.isArray(footprint.drawings)).toBe(true)
    }
    // 非数组组与非数组对剔空后兜成占位对 ['', -1]；缺下标的对（['R1']）不剔除——改写成
    // 位号字符串加 undefined 下标，'undefined' 键由补键循环兜住，上游直读得到空串
    expect(sanitized.bom.fields).toStrictEqual({ 0: ['', ''], '-1': ['', ''], 'undefined': ['', ''] })
    expect(sanitized.bom.both).toStrictEqual([[['', -1]], [['', -1]], [['R1', undefined]]])
    for (const group of sanitized.bom.both) {
      expect(group.length).toBeGreaterThan(0)
      for (const pair of group) {
        expect(Array.isArray(pair)).toBe(true)
        expect(typeof (pair as unknown[])[0]).toBe('string')
      }
    }
  })
})

describe('查看器页面的内容安全策略', () => {
  it('政策收得最紧：默认全禁，脚本与样式只认本站加内联，base / form / 嵌套框架收死', () => {
    expect(VIEWER_CSP).toContain("default-src 'none'")
    expect(VIEWER_CSP).toContain("script-src 'self' 'unsafe-inline'")
    expect(VIEWER_CSP).toContain("style-src 'self' 'unsafe-inline'")
    expect(VIEWER_CSP).toContain("img-src 'self' data:")
    expect(VIEWER_CSP).toContain("font-src 'self'")
    expect(VIEWER_CSP).toContain("connect-src 'self'")
    expect(VIEWER_CSP).toContain("base-uri 'none'")
    expect(VIEWER_CSP).toContain("form-action 'none'")
    expect(VIEWER_CSP).toContain("frame-ancestors 'self'")
  })

  it('查看器路由把这个头真的放进响应（只有常量、头不在的话页面照跑、谁也不会报错——这里钉住，e2e 在真实环境再核响应头）', () => {
    // 同上：jsdom 下 import.meta.url 不是 file: 协议，按 cwd（apps/web）定位路由源码
    const source = readFileSync(resolve(process.cwd(), 'src/app/(workbench)/solder/[id]/viewer/route.ts'), 'utf8')
    expect(source).toContain("'Content-Security-Policy': VIEWER_CSP")
    // 政策常量只住在模板服务里：路由不得再抄一份自己的（两份会各自漂移）
    expect(source).not.toContain('const VIEWER_CSP')
  })
})

describe('模板结构', () => {
  const html = renderViewerHtml({ pcbdata: { metadata: { title: '板', revision: 'R1', company: 'C', date: '2026-12-19' } }, dark: true, title: '板' })

  it('上游文件按顺序加载，配置与 pcbdata 的内联脚本在最前', () => {
    const order = ['var config =', 'var pcbdata =', ...['split.js', 'lz-string.js', 'pep.js', 'util.js', 'render.js', 'table-util.js', 'ibom.js'].map((name) => `${IBOM_VENDOR_BASE}/${name}`)]
    let at = -1
    for (const marker of order) {
      const found = html.indexOf(marker)
      expect(found, `${marker} 应当出现在前一个之后`).toBeGreaterThan(at)
      at = found
    }
    expect(html).toContain(`href="${IBOM_VENDOR_BASE}/ibom.css"`)
  })

  it('dark=true 时 config.dark_mode 为 true；桥接脚本带正向高亮与反向事件', () => {
    expect(html).toContain('"dark_mode":true')
    expect(html).toContain('solder:highlight')
    expect(html).toContain('solder:ibom-highlight')
    expect(html).toContain('EventHandler.registerCallback(IBOM_EVENT_TYPES.HIGHLIGHT_EVENT')
  })

  it('上游要找的元素 id 都在页面上（缺一个 window.onload 就会中断）', () => {
    for (const id of ['topmostdiv', 'frontcanvas', 'backcanvas', 'bomdiv', 'canvasdiv', 'bombody', 'bomhead', 'dbg', 'bomCheckboxes', 'darkmodeCheckbox', 'fullscreenCheckbox', 'boardRotation', 'title', 'revision', 'company', 'filedate', 'variant', 'bom-btn', 'lr-btn', 'tb-btn', 'fl-btn', 'fb-btn', 'bl-btn', 'bom-grouped-btn', 'bom-ungrouped-btn', 'bom-netlist-btn', 'stats-components-front', 'stats-groups-total', 'stats-th-pads', 'checkbox-stats', 'toptoggle', 'markWhenCheckedContainer', 'highlightpin1', 'F_bg', 'B_hl']) {
      expect(html.includes(`id="${id}"`), `缺少元素 #${id}`).toBe(true)
    }
  })
})
