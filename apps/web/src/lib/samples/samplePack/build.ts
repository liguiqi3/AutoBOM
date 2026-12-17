import ExcelJS from 'exceljs'
import JSZip from 'jszip'

import { buildBomSamples, buildMaterialCatalog, buildMaterialRows, buildTruthRows, FICTION_CUSTOMERS, materialParameters, sampleRows } from './index'
import { MATERIAL_HEADERS } from './materials'
import { TRUTH_HEADERS } from './truthTable'
import { newSampleWorkbook, SAMPLE_STAMP, writeTable } from './workbooks'

// 示例数据包的全部工作簿，内容只由代码决定：生成脚本把它们写进仓库根目录的 samples/，
// 用例拿同一份结果与提交的文件比。这里不碰文件系统
export type SampleWorkbook = { file: string; workbook: ExcelJS.Workbook }

export const buildSampleWorkbooks = (): SampleWorkbook[] => {
  const catalog = buildMaterialCatalog()
  const samples = buildBomSamples(catalog)
  const customerNames = FICTION_CUSTOMERS.map((customer) => customer.name)

  const materialsWorkbook = newSampleWorkbook()
  writeTable(materialsWorkbook, { sheetName: '物料库', headers: [...MATERIAL_HEADERS], rows: buildMaterialRows(catalog, materialParameters).map((row) => ({ ...row })) })

  const truthWorkbook = newSampleWorkbook()
  writeTable(truthWorkbook, { sheetName: '真值表', headers: [...TRUTH_HEADERS], rows: buildTruthRows(customerNames) })

  const boms = samples.map((sample) => {
    const workbook = newSampleWorkbook()
    let startIndex = 0
    for (const sheet of sample.sheets) {
      writeTable(workbook, { sheetName: sheet.sheetName, headers: sheet.headers, rows: sampleRows(sample, sheet, startIndex), caption: sheet.caption })
      startIndex += sheet.lines.length
    }
    return { file: `bom/${sample.file}`, workbook }
  })

  return [{ file: 'materials.xlsx', workbook: materialsWorkbook }, { file: 'truth-table.xlsx', workbook: truthWorkbook }, ...boms]
}

// ExcelJS 写压缩包时把每个条目的修改时间写成当时的时刻，内容不变字节也会变。这里统一改成固定值：
// 同样的代码写出逐字节相同的文件，重新生成而内容没变时，仓库里的文件不会跟着变
export const workbookBytes = async (workbook: ExcelJS.Workbook): Promise<Buffer> => {
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer())
  for (const entry of Object.values(zip.files)) entry.date = SAMPLE_STAMP
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
