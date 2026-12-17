import { describe, expect, it } from 'vitest'

import { probe as probeBom } from '../excel/bom'
import { probe as probeMaterials } from '../excel/materials'
import { probe as probeTruthRecords } from '../excel/truth-records'
import { isSupportedWorkbookExtension, workbookAccept, workbookExtensionLabel } from './workbookSupport'

describe('workbook support', () => {
  it('only accepts xlsx and xlsm workbook extensions', () => {
    expect(isSupportedWorkbookExtension('example.xlsx')).toBe(true)
    expect(isSupportedWorkbookExtension('example.xlsm')).toBe(true)
    expect(isSupportedWorkbookExtension('example.xls')).toBe(false)
    expect(workbookAccept).toBe('.xlsx,.xlsm')
    expect(workbookExtensionLabel).toBe('.xlsx、.xlsm')
  })

  it('rejects legacy xls consistently across workbook importers', async () => {
    await expect(probeBom('legacy.xls')).resolves.toEqual({
      matched: false,
      reason: '不支持的 BOM 文件扩展名：.xls',
    })
    await expect(probeMaterials('legacy.xls')).resolves.toEqual({
      matched: false,
      reason: '不支持的物料库文件扩展名：.xls',
    })
    await expect(probeTruthRecords('legacy.xls')).resolves.toEqual({
      matched: false,
      reason: '不支持的真值表文件扩展名：.xls',
    })
  })
})
