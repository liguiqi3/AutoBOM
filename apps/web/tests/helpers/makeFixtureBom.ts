import { mkdtemp, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'

import ExcelJS from 'exceljs'

// E2E 全链路剧本用的小型 BOM fixture：运行时生成（内容含时间戳保证 sha256 唯一，
// 避免触发上传幂等去重跳过）；RC0603FR-071KL 为库内确定性 PN（精确命中）
export const makeFixtureBom = async (): Promise<string> => {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('客户BOM')
  worksheet.addRow(['位号', '数量', '性能参数', '厂商PN列', '客户封装'])
  worksheet.addRow(['R101', 1, `贴片电阻 10K ±1% 1/10W 0603 rev${stamp}`, 'RC0603FR-071KL', '0603'])
  worksheet.addRow(['R102', 2, '贴片电阻 33K ±1% 0603', '', '0603'])
  worksheet.addRow(['C201', 1, '贴片电容 100nF 50V X7R 0603', '', '0603'])
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-e2e-bom-'))
  const filePath = path.join(tempDir, `e2e-bom-${stamp}.xlsx`)
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
  await writeFile(filePath, buffer)
  return filePath
}
