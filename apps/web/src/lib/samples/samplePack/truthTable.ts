// 虚构的真值表：三位客户过去确认过的「位号前缀 → 类别 → 封装」。
// 真值签名是「客户名|位号RE|类别|封装」：匹配时位号按正则测，类别与封装宽松比较（相等，或一方包含另一方）。
// 类别写类别词（电阻、电容……）：与行上推断出的「电阻类」宽松相等，也与物料库的类别（贴片电阻）宽松相等，
// 命中的候选因此得到「真值库确认类别」的加分；写错了会在自检里报出来。
// 位号的正则里不能有竖线：签名按竖线分段

export const TRUTH_HEADERS = ['客户名', '位号RE', '类别确认', '封装', '备注'] as const
export type TruthRow = Record<(typeof TRUTH_HEADERS)[number], string>

// [位号正则, 类别, 封装（空串是不限封装）, 备注]
type TruthRule = [pattern: string, category: string, pkg: string, note: string]

const passiveRules = (smallPackage: string, mediumPackage: string): TruthRule[] => [
  [`^R\\d+$`, '电阻', smallPackage, '主板上的电阻'],
  [`^R\\d+$`, '电阻', mediumPackage, '电源部分的电阻'],
  [`^R\\d+$`, '电阻', '', '其余封装的电阻'],
  [`^C\\d+$`, '电容', smallPackage, '去耦电容'],
  [`^C\\d+$`, '电容', mediumPackage, '滤波电容'],
  [`^C\\d+$`, '电容', '', '其余封装的电容'],
]

const discreteRules = (smallDiode: string, powerDiode: string): TruthRule[] => [
  [`^D\\d+$`, '分立', smallDiode, '信号二极管'],
  [`^D\\d+$`, '分立', powerDiode, '整流与保护'],
  [`^LED\\d+$`, '分立', '', '指示灯'],
  [`^Q\\d+$`, '分立', 'SOT-23', '三极管与 MOS 管'],
]

const RULES: Record<string, TruthRule[]> = {
  ExampleWorks: [
    ...passiveRules('0603', '0805'),
    ['^L\\d+$', '电感', '', ''],
    ['^FB\\d+$', '电感', '0603', '电源入口的磁珠'],
    ['^D\\d+$', '分立', 'SOD-123', '信号二极管'],
    ['^D\\d+$', '分立', 'SMA', '整流与保护'],
    ['^LED\\d+$', '分立', '', '指示灯'],
    ['^Q\\d+$', '分立', 'SOT-23', ''],
    ['^U\\d+$', '集成电路', '', ''],
    ['^J\\d+$', '连接器', '', ''],
    ['^CN\\d+$', '连接器', '', ''],
  ],
  'Fernwood Instruments': [
    ...passiveRules('0603', '0805'),
    ['^R\\d+$', '电阻', '0402', ''],
    ['^L\\d+$', '电感', '', ''],
    ['^FB\\d+$', '电感', '', ''],
    ...discreteRules('SOD-123', 'SMA'),
    ['^U\\d+$', '集成电路', '', ''],
    ['^J\\d+$', '连接器', '', ''],
    // 晶振的类别推断不出来（描述里出现晶振就不按单位推断，类别留空），类别留空的行不比较真值类别：这一条按位号命中
    ['^Y\\d+$', '晶振', '', ''],
  ],
  'Lakeshore Controls': [
    ['^R\\d+$', '电阻', '0603', ''],
    ['^R\\d+$', '电阻', '', ''],
    ['^C\\d+$', '电容', '0603', ''],
    ['^C\\d+$', '电容', '', ''],
    ['^L\\d+$', '电感', '', ''],
    ['^D\\d+$', '分立', '', ''],
    ['^Q\\d+$', '分立', '', ''],
    ['^U\\d+$', '集成电路', '', ''],
    ['^J\\d+$', '连接器', '', ''],
  ],
}

// 真值表的行：按客户名分组，组内按 RULES 的顺序
export const buildTruthRows = (customerNames: readonly string[]): TruthRow[] =>
  customerNames.flatMap((customer) =>
    (RULES[customer] ?? []).map(([pattern, category, pkg, note]) => ({ 客户名: customer, 位号RE: pattern, 类别确认: category, 封装: pkg, 备注: note })),
  )
