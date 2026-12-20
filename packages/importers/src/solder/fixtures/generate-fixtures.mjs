// 生成 solder 夹具里的两份 XLSX（虚构数据）。用仓库里已有的 exceljs 跑一次：
//   node packages/importers/src/solder/fixtures/generate-fixtures.mjs
// 改了这里的行就重新生成并一起提交（夹具测试会核对解析结果与 expected/ 的 JSON 一致）。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// 工作树里的 node_modules 是目录联接；从这里解析仓库自己的 exceljs
const ExcelJS = require('exceljs')

const here = path.dirname(fileURLToPath(import.meta.url))

const workbook = new ExcelJS.Workbook()
const sheet = workbook.addWorksheet('贴片坐标')

// 文件头：单位声明（mm）——表头之前的行
sheet.addRow(['单位', 'mm'])
sheet.addRow(['位号', '封装', '注释', '层', '中心X(mm)', '中心Y(mm)', '旋转'])
sheet.addRow(['R1', '0603', '10k', '顶层', 12.5, 8.2, 90])
sheet.addRow(['R2', '0603', '10k', '顶层', 14, 8.2, 0])
sheet.addRow(['C1', '0603', '100nF', '底层', 18, 6, 0])
sheet.addRow(['C2', '0603', '100nF', '底层', 20, 10, 0])
sheet.addRow(['D1', 'SOD-123', 'EW-1001', '顶层', 10, 3, 0])
sheet.addRow(['U1', 'SOT-23', 'Example MCU', '顶层', 25, 12, 270])

await workbook.xlsx.writeFile(path.join(here, 'pick-and-place-example.xlsx'))

const bomWorkbook = new ExcelJS.Workbook()
const bomSheet = bomWorkbook.addWorksheet('焊接BOM')

bomSheet.addRow(['位号', '值', '封装', '数量', '备注'])
bomSheet.addRow(['R1-R5', '10kΩ', '0603', null, '1% 电阻'])
bomSheet.addRow(['C1,C2,C3', '100nF', '0603', 3, null])
bomSheet.addRow(['U1', 'Example MCU', 'SOT-23', 1, '主控'])
bomSheet.addRow(['D1', 'EW-1001', 'SOD-123', 1, null])
bomSheet.addRow(['J1', 'Header 2.54', 'HDR-2.54', 1, null])
bomSheet.addRow(['R1', '10kΩ', '0603', 1, '重复位号，测试去重'])
bomSheet.addRow(['R100-R400', '越界范围', '0603', null, '跨度超过 200，不展开'])

await bomWorkbook.xlsx.writeFile(path.join(here, 'bom-example.xlsx'))
console.log('fixtures written')
