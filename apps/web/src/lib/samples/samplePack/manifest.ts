import type { BomSample } from './boms'

// 示例清单 samples/bom/samples.json：recommended 是上传页置顶的几份；其中 seed 不是 none 的也是 pnpm seed:demo 预置的几份。
// 置顶但不预置的那一份（Lakeshore 的 IO 板，seed 为 none）留给试用的人自己在上传页导一次：清单照样写它的归属客户，
// pnpm seed:demo 把这位客户建出来放进试用账号的客户范围，选用之后客户自动切过去（清单第 166 节；此前它不在清单里，只能挂在别的演示客户名下导入）
// 说明是数据，不进词典：上传页按界面语言取中文或英文那一条

export type SampleSeed = 'open' | 'reviewed' | 'none'

// revisionOf：这一份是哪一份的新版本（清单第 190 节）。pnpm seed:demo 把它归到那个版本所属的项目下；没有就是独立的一份
export type SampleManifestEntry = { file: string; customer: string; rows: number; note: string; noteEn: string; seed: SampleSeed; revisionOf?: string }

export type SampleManifest = { recommended: SampleManifestEntry[]; excludeDirs: string[]; exclude: string[] }

const LISTED: Record<string, { seed: SampleSeed; note: string; noteEn: string; revisionOf?: string }> = {
  'ExampleWorks_ControlBoard_R03.xlsx': {
    seed: 'reviewed',
    note: 'ExampleWorks 的控制板，最常见的一套表头。有料号的行、只写参数的阻容、库里没有的结构件都有；匹配上的行已经替你确认过了，首选并列的 3 行（公差 1% 对 5% 的电阻）留给你自己挑',
    noteEn: 'ExampleWorks control board with the most common headers: rows with an MPN, parameter-only passives and a few mechanical parts that are not in the library. Matched rows are already confirmed; the 3 rows with a tied top candidate (a 1% against a 5% resistor) are left for you to choose',
  },
  'ExampleWorks_PowerBoard_R01.xlsx': {
    seed: 'open',
    note: 'ExampleWorks 的电源板，客户没有给料号、整张表只写参数，留在复核队列里。阻容感靠参数都对上了；分不出的并列候选、库里没有的容量、参数不够的 IC 要人来判断',
    noteEn: 'ExampleWorks power board without an MPN column, left in the review queue: passives are all found by parameters; tied candidates, a capacitance that is not in the library and ICs with too few parameters are left to the reviewer',
  },
  'Fernwood_MainBoard_AVL_R02.xlsx': {
    seed: 'open',
    note: 'Fernwood Instruments 的 AVL：英文表头与英文描述。有不写料号、靠描述里的器件关键词找回来的行',
    noteEn: 'AVL from Fernwood Instruments with English headers and descriptions, including rows without an MPN that are found by the device keyword in the description',
  },
  'Lakeshore_IOBoard_MultiPN_R01.xlsx': {
    seed: 'none',
    note: 'Lakeshore Controls 的接口板：表头上方多一行标题，一部分行写着两个料号（两种封装均可，或是新旧两个品牌的料号）。演示数据里没有预置这一份，选它自己导一次',
    noteEn: 'Lakeshore Controls IO board with a title row above the headers and two part numbers on some rows (either package fits, or an old brand next to a new one). It is not preloaded in the demo data, so import it yourself',
  },
  'ExampleWorks_ControlBoard_R04.xlsx': {
    seed: 'open',
    revisionOf: 'ExampleWorks_ControlBoard_R03.xlsx',
    note: 'ExampleWorks 控制板的第四版：拿第三版按一份改版单改出来的（数量、换料、删除、新增、位号调整都有），留在复核队列里。和第三版一起用来看「换版对比」',
    noteEn: 'Fourth revision of the ExampleWorks control board, changed from R03 the way a real change notice would (quantity, part swap, removals, additions and a moved refdes), left in the review queue. Compare it with R03 to see the version compare',
  },
}

// 清单：rows 由调用方给（用导入器读生成好的工作簿数出来的行数）。seed 为 none 的也写进去：置顶，只是不预置
export const buildSampleManifest = (samples: BomSample[], rowCountOf: (file: string) => number): SampleManifest => ({
  recommended: samples.flatMap((sample) => {
    const listed = LISTED[sample.file]
    if (!listed) return []
    return [{ file: sample.file, customer: sample.customer, rows: rowCountOf(sample.file), note: listed.note, noteEn: listed.noteEn, seed: listed.seed, ...(listed.revisionOf ? { revisionOf: listed.revisionOf } : {}) }]
  }),
  excludeDirs: [],
  exclude: [],
})

// 清单文件的文本：两格缩进、末尾换行，方便在差异里看
export const manifestText = (manifest: SampleManifest): string => `${JSON.stringify(manifest, null, 2)}\n`
