// 电容的介质（物料库参数记录的温度特性）的规范写法：不分大小写，去掉字母与数字之外的字符（规则算子读出来的片段
// 可能带着两侧的分隔符）；NP0、NPO、C0G、COG 是同一种介质，归成 C0G。没有可认的字符时是空串。
// 参数匹配（行上的介质与库里的介质比）与并列判断（两只候选的规格是不是相同）共用这一处，免得一个算对得上、一个算规格不同
const classOneSpellings = new Set(['NP0', 'NPO', 'C0G', 'COG'])

export const dielectricKeyOf = (value: unknown): string => {
  const code = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return classOneSpellings.has(code) ? 'C0G' : code
}
