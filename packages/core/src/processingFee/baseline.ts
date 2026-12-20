// 开发生成的第一版加工费基线（PRD R2：加工费没有真实数据，由开发按规则库生成一版，标明「生成」）。
// 纯函数、输出确定（同样的输入没有输入——每次调用都返回同一份内容，测试里核对两次调用相同）。
//
// 量级口径（开发先定的，维护人可以否决、规则库里可以整份替换）：按小批量贴片加工的量级定的，
// 不是真实报价。板厂公开的计价大多是按焊点 / 按档位收的，与本表的「按件」口径对不上，
// 所以基线的数字全部是开发定的，sources 里只记检查项口径的出处，不给数字编出处。
//
// 基线不含上调：0.3 元的统一上调（STANDARD_UPLIFT_PER_PIECE_CNY）在应用侧用 applyUplift 叠加，
// 拆分总成本时用基线（不含上调），取费给报价时用 processingFeePerPiece（含上调）。
import type { DfmCheck, ProcessingFeeBaseRule, ProcessingFeeList } from './types'

// 「现有加工费统一上调 0.3 元」（维护人 2026-12-19）——加在每一只料每一次加工的单件加工费上
export const STANDARD_UPLIFT_PER_PIECE_CNY = 0.3

// 贴片按尺寸码的单件基线（元/件）：越小的料越难贴，01005 反而比 0402 贵
const SMT_SIZE_FEES: ReadonlyArray<readonly [string, number]> = [
  ['01005', 0.3],
  ['0201', 0.2],
  ['0402', 0.1],
  ['0603', 0.1],
  ['0805', 0.12],
  ['1206', 0.12],
  ['1210', 0.15],
  ['1812', 0.18],
  ['2010', 0.2],
  ['2512', 0.25],
]

// 贴片按字母族的单件基线（元/件）
const SMT_FAMILY_FEES: ReadonlyArray<readonly [string, number]> = [
  ['SOT', 0.15],
  ['SOD', 0.15],
  ['MELF', 0.15],
  ['SOP', 0.3],
  ['SSOP', 0.3],
  ['TSSOP', 0.3],
  ['MSOP', 0.3],
  ['QFP', 0.5],
  ['LQFP', 0.5],
  ['QFN', 0.45],
  ['DFN', 0.45],
  ['BGA', 1.5],
  ['LGA', 0.5],
  ['DPAK', 0.3],
  ['D2PAK', 0.3],
  ['TO', 0.3],
]

// 检索日期 2026-12-19 核过的两处公开工艺资料：只取检查项的口径（哪类封装/工艺要多一道关），
// 不取数字——板厂按焊点计价的口径与本表按件计价的基线对不上，数字是开发定的。
const SOURCES: ProcessingFeeList['sources'] = [
  {
    url: 'https://jlcpcb.com/capabilities/pcb-assembly-capabilities',
    title: 'JLCPCB PCB Assembly Capabilities（板厂公开的贴装工艺能力页）',
    date: '2026-12-19',
    usedFor:
      'tiny-package / fine-pitch-ic / bga / double-sided / mixed-technology / connector 的检查项口径：最小封装 01005、最小 IC 间距 0.35–0.4mm、BGA 要 X-ray 抽检、标准服务支持双面贴装、插件走波峰焊、线到板连接器手焊另收费',
  },
  {
    url: 'https://www.eurocircuits.com/technical-guidelines/pcb-assembly-guidelines/',
    title: 'Eurocircuits PCB Assembly Guidelines（板厂公开的贴装工艺指南）',
    date: '2026-12-19',
    usedFor: 'bga / mixed-technology 的检查项口径：BGA/QFN/LGA 的焊点检查与选择性波峰焊的工艺说明',
  },
]

// DFM 检查项（生成的第一版）：条件写在 assessDfm 里，id 对应；这里只存风险等级、默认中文文案与每件调整额。
const DFM_CHECKS: DfmCheck[] = [
  {
    id: 'tiny-package',
    risk: 'medium',
    title: '微小封装',
    message: '0201 及更小的封装对贴片精度与钢网厚度有要求，小批量建议改用 0402 及以上',
    adjustmentPerPieceCNY: 0.1,
  },
  {
    id: 'fine-pitch-ic',
    risk: 'low',
    title: '细间距集成电路',
    message: '引脚间距细的集成电路：注意钢网开孔与回流曲线',
    adjustmentPerPieceCNY: 0.05,
  },
  {
    id: 'bga',
    risk: 'high',
    title: 'BGA',
    message: 'BGA 的焊点看不见，需要 X-ray 或切片抽检',
    adjustmentPerPieceCNY: 0.5,
  },
  {
    id: 'double-sided',
    risk: 'low',
    title: '双面回流',
    message: '双面回流：底面的元件要过两次回流',
    adjustmentPerPieceCNY: 0.05,
  },
  {
    id: 'mixed-technology',
    risk: 'medium',
    title: '贴片插件混装',
    message: '贴片与插件混装：插件要波峰焊或选择性焊，多一道工序',
    adjustmentPerPieceCNY: 0.2,
  },
  {
    id: 'manual-insertion',
    risk: 'low',
    title: '手插件较多',
    message: '手插件较多，工时按插件数另估',
    // 不调金额：工时另估，不给每件调整额
  },
  {
    id: 'connector',
    risk: 'low',
    title: '连接器',
    message: '连接器要注意插装力与加固',
    adjustmentPerPieceCNY: 0.05,
  },
  {
    id: 'large-heavy',
    risk: 'low',
    title: '大尺寸或较重元件',
    message: '大尺寸或较重的元件：注意贴装偏移与回流时的自对准',
    adjustmentPerPieceCNY: 0.05,
  },
]

const BASE_FEES: ProcessingFeeBaseRule[] = [
  ...SMT_SIZE_FEES.map(([family, feeCNY]) => ({
    id: `smt-size-${family}`,
    processCategory: 'smt' as const,
    packageFamily: family,
    feeCNY,
  })),
  ...SMT_FAMILY_FEES.map(([family, feeCNY]) => ({
    id: `smt-family-${family}`,
    processCategory: 'smt' as const,
    packageFamily: family,
    feeCNY,
  })),
  { id: 'smt-default', processCategory: 'smt', feeCNY: 0.15 },
  { id: 'mi', processCategory: 'mi', feeCNY: 0.15 },
  { id: 'ri', processCategory: 'ri', feeCNY: 0.12 },
  { id: 'ai', processCategory: 'ai', feeCNY: 0.1 },
  { id: 'rivet', processCategory: 'rivet', feeCNY: 0.3 },
  { id: 'other', processCategory: 'other', feeCNY: 0.25 },
]

// 生成的第一版：source 是 'generated'，note 写明来路；不含上调（uplift 不设）。
export const generateBaselineFeeList = (): ProcessingFeeList => ({
  version: 'generated-1',
  note: '开发生成的第一版，按小批量贴片加工的量级定的，不是真实报价，可在规则库里替换',
  source: 'generated',
  sources: SOURCES.map((ref) => ({ ...ref })),
  baseFees: BASE_FEES.map((rule) => ({ ...rule })),
  dfmChecks: DFM_CHECKS.map((check) => ({ ...check })),
})
