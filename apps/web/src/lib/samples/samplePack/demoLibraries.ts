import type { MaterialSpec } from './fiction'
import { buildMaterialCatalog } from './fiction'
import { buildMaterialRow, type MaterialRow, MATERIAL_HEADERS } from './materials'
import { materialParameters } from './parameters'

// 演示用自建物料库（清单第 206 节）：pnpm seed:demo 给试用账号建两个私有物料库、各导入一份物料表，
// 让在线演示里一打开「我的物料库」就能看到自建库、修订号与自己的物料编码；上传 BOM 时也能选库匹配。
// 物料取自虚构示例数据包里的同一批（客户、制造商、料号都是编的），只把物料编号换成本库自己的写法（不换成 AB 编号）。
// 工作簿由 samplePack/build.ts 用与 samples/ 同一套写表函数与固定时间戳生成，提交在 samples/libraries/ 下（随示例数据包与镜像走）：
// 运行时（seed:demo）只读这两份文件，不依赖生成工作簿用的开发依赖

export type DemoLibrarySpec = {
  // 物料库的名称与说明（数据，不跟界面语言变）
  name: string
  description: string
  // 工作簿在示例数据包里的相对路径
  file: string
  // 物料编号的前缀：本库自己的编号写成 前缀-两位序号
  codePrefix: string
  // 取示例数据包里的哪几只物料（按制造商零件编号对上）
  manufacturerPNs: readonly string[]
}

// 两个演示库：常用阻容（BOM 里最多的阻容感）与器件和接口（电源、接口、二极管、晶振与连接器）
export const DEMO_LIBRARIES: readonly DemoLibrarySpec[] = [
  {
    name: '演示 · 常用阻容（自建）',
    description: '演示数据：常用贴片阻容感用自己的物料编码维护，按自己的物料表导入。可以改名、删除，或者自己新建一个库。',
    file: 'libraries/demo-passives.xlsx',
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
    file: 'libraries/demo-devices.xlsx',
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

// 一个演示库写进工作簿的行（列与物料库示例同一套 MATERIAL_HEADERS）
export const buildDemoLibraryRows = (spec: DemoLibrarySpec, catalog: readonly MaterialSpec[] = buildMaterialCatalog()): MaterialRow[] =>
  buildDemoLibraryMaterials(spec, catalog).map((item) => buildMaterialRow(item, materialParameters(item)))

export { MATERIAL_HEADERS }
