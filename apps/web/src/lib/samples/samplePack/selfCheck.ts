import { bomImporter } from '@autobom/importers'
import type { BomNormalizedRow, NormalizedRecord, ParsedRecord } from '@autobom/importers'

import { NOT_APPLICABLE, sampleRows } from './boms'
import type { BomLine, BomSample, BomSheet, SheetRow } from './boms'
import { indexByPN } from './fiction'
import type { MaterialSpec } from './fiction'
import { buildMaterialRows, storedParameters } from './materials'
import { analyzeRow, materialParameters, parameterStage, TEMPERATURE_PATTERNS, valuesOfHints } from './parameters'
import type { ParameterValues } from './parameters'

// 生成器的自检：示例数据自己有没有写错。任何一条不过都抛错，生成脚本与用例共用。
//   1 物料编码与料号在目录里唯一
//   2 每份 BOM 的位号不重复；每一行读出来的料号，与这一行定义里要写的料号一致（没写料号的行不能带出别的料号）
//   3 标成参数匹配的行，按匹配管线的三档查询确实能在那一档找到标的那只物料
//   4 标成匹配不上、又没写料号的行，物料库里没有任何一只物料能被参数匹配找到（档位与描述两档回退不在这里判断）
// 同一套检查接两种行来源：写文件之前按定义的文字现算；写完之后用导入器读出来的结果，
// 后者带着导入器真实的处理（空格子往下填充、「/」这类写法），两遍都过才算数
// 读工作簿的那一遍要带上介质算子（TEMPERATURE_PATTERNS）读，否则行上没有介质提示，与真实导入的结果对不上

export type StoredMaterial = { code: string; category?: string; values: ParameterValues }

// 物料库工作簿里存下来的参数（与导入器读列的顺序一致）：自检按它判断，而不是按提取出来的值
export const storedMaterials = (catalog: MaterialSpec[]): StoredMaterial[] => {
  const rows = buildMaterialRows(catalog, materialParameters)
  return catalog.map((item, index) => ({ code: item.code, category: rows[index]?.['物料组(第三页)'], values: storedParameters(rows[index]!) }))
}

const fail = (message: string): never => {
  throw new Error(`示例数据自检没有通过：${message}`)
}

const countUnique = (values: string[]) => new Set(values).size

// 一行的来历：位号、读出来的料号、推断的类别、参数提示
export type CheckedRow = { refdes?: string; pns: string[]; category?: string; values: ParameterValues }
export type RowSource = (sample: BomSample, sheet: BomSheet, index: number) => CheckedRow

const toValues = valuesOfHints

// 读示例 BOM 的行时带着介质算子归一化并校验（生成脚本与用例的「读回工作簿之后」那一遍自检用）：
// 不带算子读，行上就没有介质提示，与真实导入写进行上的结果对不上
export const normalizeSampleBom = (records: ParsedRecord[]): NormalizedRecord<BomNormalizedRow>[] =>
  bomImporter.validate(bomImporter.normalize(records, { parameterPatterns: TEMPERATURE_PATTERNS }))

const pnsOf = (line: BomLine): string[] => line.pns ?? (line.expect === 'pn' && line.item ? [line.item.manufacturerPN] : [])
const isRealPN = (pn: string) => pn.trim() !== '' && pn.trim() !== NOT_APPLICABLE
// 这些料号里在物料目录中的那几只
const knownOf = (pns: string[], byPN: Map<string, MaterialSpec>) => pns.flatMap((pn) => byPN.get(pn.trim().toUpperCase()) ?? [])
// 某一张表第一行的序号：前面的表各有多少行
const startIndex = (sample: BomSample, sheet: BomSheet) => sample.sheets.slice(0, sample.sheets.indexOf(sheet)).reduce((sum, item) => sum + item.lines.length, 0)

// 写文件之前：按定义里的封装、描述、位号现算一遍（不带料号：写了料号的行靠料号匹配，不走参数）
const rowsCache = new WeakMap<BomSheet, { sample: BomSample; rows: SheetRow[] }>()
const rowsOf = (sample: BomSample, sheet: BomSheet): SheetRow[] => {
  const cached = rowsCache.get(sheet)
  if (cached && cached.sample === sample) return cached.rows
  const rows = sampleRows(sample, sheet, startIndex(sample, sheet))
  rowsCache.set(sheet, { sample, rows })
  return rows
}

export const definedRowSource: RowSource = (sample, sheet, index) => {
  const line = sheet.lines[index]!
  const analyzed = analyzeRow({
    refdes: line.refdes,
    // 封装列里写的内容（「/」就是没写）
    packageRaw: [rowsOf(sample, sheet)[index]?.[sheet.roles.package ?? '']].flatMap((value) => (value && value !== NOT_APPLICABLE ? [String(value)] : []))[0],
    description: line.description,
  })
  return { refdes: line.refdes, pns: pnsOf(line), category: analyzed.category, values: analyzed.values }
}

// 写完之后：导入器读工作簿读出来的行（parse → normalize 之后的结果，已经按工作表分好）
export const importedRowSource = (recordsOf: (sheetName: string) => NormalizedRecord<BomNormalizedRow>[]): RowSource => (sample, sheet, index) => {
  const normalized = recordsOf(sheet.sheetName)[index]?.normalized
  if (!normalized) fail(`${sample.file} 的工作表「${sheet.sheetName}」读出来不足 ${index + 1} 行`)
  const data = normalized.normalizedData
  return {
    refdes: normalized.refdes,
    pns: Array.isArray(normalized.manufacturerPNs) ? normalized.manufacturerPNs.map(String) : [],
    category: typeof data.category === 'string' ? data.category : undefined,
    values: toValues((data.parameterHints ?? {}) as Record<string, unknown>),
  }
}

// 一份工作簿读出来的全部行 → 行来源。导入器在每一行的原始数据里记了它来自哪张工作表，按它分组
export const importedFileSource = (records: NormalizedRecord<BomNormalizedRow>[]): RowSource => {
  const bySheet = new Map<string, NormalizedRecord<BomNormalizedRow>[]>()
  for (const record of records) {
    const name = String(record.raw.__sheetName ?? '')
    bySheet.set(name, [...(bySheet.get(name) ?? []), record])
  }
  return importedRowSource((sheetName) => bySheet.get(sheetName) ?? [])
}

// 检查的主体：行从 rowSource 来
export const checkSamplePackRows = (catalog: MaterialSpec[], samples: BomSample[], rowSource: RowSource, stageName: string): void => {
  if (catalog.length === 0) fail('物料目录是空的')
  if (countUnique(catalog.map((item) => item.code)) !== catalog.length) fail('物料编码有重复')
  if (countUnique(catalog.map((item) => item.manufacturerPN)) !== catalog.length) fail('制造商料号有重复')

  const byPN = indexByPN(catalog)
  const stored = storedMaterials(catalog)
  const storedByCode = new Map(stored.map((item) => [item.code, item]))
  // 各类参数匹配的行应当落在哪一档；靠描述关键词回退的行不该被参数匹配找到
  const wanted: Partial<Record<BomLine['expect'], string | null>> = { param: 'precise', relaxed: 'relaxed', minimal: 'minimal', rule: null }

  for (const sample of samples) {
    const allLines = sample.sheets.flatMap((sheet) => sheet.lines)
    if (allLines.length === 0) fail(`${sample.file} 一行都没有`)
    if (countUnique(allLines.map((line) => line.refdes)) !== allLines.length) fail(`${sample.file} 的位号有重复`)
    for (const sheet of sample.sheets) {
      for (const [index, line] of sheet.lines.entries()) {
        const where = `${stageName}：${sample.file} 的工作表「${sheet.sheetName}」第 ${index + 1} 行（${line.refdes}）`
        const row = rowSource(sample, sheet, index)
        if (row.refdes !== line.refdes) fail(`${where} 读出来的位号是 ${row.refdes || '空'}`)
        // 读出来的料号要与定义要写的一致（去空白、不分大小写；「/」不算料号）
        const real = (pns: string[]) => [...new Set(pns.filter(isRealPN).map((pn) => pn.trim().toUpperCase()))].sort()
        const read = real(row.pns)
        const defined = real(pnsOf(line))
        if (read.join(' ') !== defined.join(' ')) fail(`${where} 读出来的料号是 [${read.join(' ') || '无'}]，与定义要写的 [${defined.join(' ') || '无'}] 不一致`)
        const known = knownOf(defined, byPN)
        if (line.expect === 'pn' && known.length === 0) fail(`${where} 标的是料号匹配，料号却不在物料目录里`)
        if (line.expect !== 'pn' && line.expect !== 'none' && known.length > 0) fail(`${where} 标的是不靠料号匹配，却带了物料目录里的料号`)
        if (line.expect === 'none' && known.length > 0) fail(`${where} 标的是匹配不上，料号却在物料目录里`)

        // 参数匹配只看没带真料号的行
        if (known.length > 0) continue
        if (line.expect === 'none') {
          const hit = stored.find((item) => parameterStage(item, row) !== null)
          if (hit) fail(`${where} 标的是匹配不上，却能靠参数匹配到 ${hit.code}（${parameterStage(hit, row)}）`)
          continue
        }
        if (!line.item) continue
        const item = storedByCode.get(line.item.code)
        const stage = item ? parameterStage(item, row) : null
        if (line.expect in wanted && stage !== wanted[line.expect]) {
          fail(`${where} 标的是${line.expect === 'param' ? '参数匹配' : ` ${line.expect} 回退`}，按三档查询${stage ? `落在 ${stage} 档` : '找不到'} ${line.item.code}`)
        }
      }
    }
  }
}

// 写文件之前的自检
export const checkSamplePack = (catalog: MaterialSpec[], samples: BomSample[]): void => checkSamplePackRows(catalog, samples, definedRowSource, '写文件之前')

// 写完之后的自检：recordsOf 按文件名给出导入器从工作簿里读出来的全部行。行数、校验结果、每张工作表的每一行都要对得上
export const checkWrittenSamplePack = (catalog: MaterialSpec[], samples: BomSample[], recordsOf: (file: string) => NormalizedRecord<BomNormalizedRow>[]): void => {
  const sources = new Map<string, RowSource>()
  const sourceOf = (file: string): RowSource => {
    const existing = sources.get(file)
    if (existing) return existing
    const source = importedFileSource(recordsOf(file))
    sources.set(file, source)
    return source
  }
  for (const sample of samples) {
    const records = recordsOf(sample.file)
    const defined = sample.sheets.flatMap((sheet) => sheet.lines).length
    if (records.length !== defined) fail(`${sample.file}：导入器读出 ${records.length} 行，定义了 ${defined} 行`)
    const invalid = records.filter((record) => record.validationErrors.length > 0)
    if (invalid.length > 0) fail(`${sample.file}：有 ${invalid.length} 行没有通过导入器的校验，第一处在第 ${invalid[0]?.rowNo} 行`)
  }
  checkSamplePackRows(catalog, samples, (sample, sheet, index) => sourceOf(sample.file)(sample, sheet, index), '读回工作簿之后')
}
