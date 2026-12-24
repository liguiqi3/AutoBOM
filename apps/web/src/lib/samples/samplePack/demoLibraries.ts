import type { MaterialSpec } from './fiction'
import { buildMaterialCatalog } from './fiction'
import { workbookBytes } from './build'
import { buildMaterialRow, MATERIAL_HEADERS } from './materials'
import { materialParameters } from './parameters'
import { newSampleWorkbook, writeTable } from './workbooks'

// 演示用自建物料库（清单第 206 节）：pnpm seed:demo 给试用账号建两个私有物料库、各导入一份物料表，
// 让在线演示里一打开「我的物料库」就能看到自建库、修订号与自己的物料编码；上传 BOM 时也能选库匹配。
// 物料取自虚构示例数据包里的同一批（客户、制造商、料号都是编的），只把物料编号换成本库自己的写法（不换成 AB 编号）。
// 工作簿在 seed:demo 运行时现生成（与 samples/ 的生成器同一套写表函数、同一份固定时间戳）：同样的代码得到逐字节相同的文件，
// 重复执行 seed:demo 时按文件哈希认出来、不再导第二遍

export type DemoLibrarySpec = {
  // 物料库的名称与说明（数据，不跟界面语言变）
  name: string
  description: string
  // 物料编号的前缀：本库自己的编号写成 前缀-两位序号
  codePrefix: string
  // 取示例数据包里的哪几只物料（按制造商零件编号对上）
  manufacturerPNs: readonly string[]
}

export type DemoLibraryFile = {
  name: string
  description: string
  filename: string
  bytes: Buffer
}

// 两个演示库：常用阻容（BOM 里最多的阻容感）与器件和接口（电源、接口、二极管、晶振与连接器）
export const DEMO_LIBRARIES: readonly DemoLibrarySpec[] = [
  {
    name: '演示 · 常用阻容（自建）',
    description: '演示数据：常用贴片阻容感用自己的物料编码维护，按自己的物料表导入。可以改名、删除，或者自己新建一个库。',
    codePrefix: 'DEMO-R',
    manufacturerPNs: [
      'NVR-0603-1002F',
      'NVR-0603-4701F',
      'NVR-0603-1001F',
      'NVR-0603-1003F',
      'NVR-0603-0000J',
      'NVR-1206-10R0F',
      'KPC-0603-104-X7R-50-K',
      'KPC-0805-106-X5R-10-M',
      'KPC-0603-105-X7R-25-K',
      'KPC-0402-101-C0G-50-J',
      'NVI-0603-103-K',
      'NVF-0603-600',
    ],
  },
  {
    name: '演示 · 器件与接口（自建）',
    description: '演示数据：电源、接口芯片、二极管、晶振与连接器放在自己的第二个库里。同一份 BOM 可以分别对着两个库匹配，对比候选与匹配率。',
    codePrefix: 'DEMO-D',
    manufacturerPNs: ['AWD-4148S', 'AWD-S340A', 'AWT-5V0AS', 'LOR-0603-RD', 'VML-3R3A', 'VPM-2403S', 'VNI-4850S', 'QZC-3225-08', 'PCN-254-1X04'],
  },
]

// 一个演示库的物料（编号换成本库自己的写法）；示例包里找不到的料号直接报错，不悄悄少几只
export const buildDemoLibraryMaterials = (spec: DemoLibrarySpec, catalog: readonly MaterialSpec[] = buildMaterialCatalog()): MaterialSpec[] =>
  spec.manufacturerPNs.map((pn, index) => {
    const item = catalog.find((material) => material.manufacturerPN === pn)
    if (!item) throw new Error(`示例数据包里没有这只物料：${pn}`)
    return { ...item, code: `${spec.codePrefix}-${String(index + 1).padStart(2, '0')}` }
  })

const workbookOf = (materials: readonly MaterialSpec[]) => {
  const workbook = newSampleWorkbook()
  writeTable(workbook, {
    sheetName: '物料库',
    headers: [...MATERIAL_HEADERS],
    rows: materials.map((item) => ({ ...buildMaterialRow(item, materialParameters(item)) })),
  })
  return workbook
}

// 演示库的工作簿（文件名用物料库名称的编码，放进对象存储与导入任务里看得到）
export const buildDemoLibraries = async (specs: readonly DemoLibrarySpec[] = DEMO_LIBRARIES): Promise<DemoLibraryFile[]> => {
  const catalog = buildMaterialCatalog()
  return Promise.all(
    specs.map(async (spec, index) => ({
      name: spec.name,
      description: spec.description,
      filename: `demo-library-${index + 1}.xlsx`,
      bytes: await workbookBytes(workbookOf(buildDemoLibraryMaterials(spec, catalog))),
    })),
  )
}
