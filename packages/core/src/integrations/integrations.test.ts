import { describe, expect, it } from 'vitest'

import { diffBomVersions } from '../bom/diff'
import { buildConfluencePageHtml, buildJiraIssuePayload } from './atlassian'
import {
  buildOdooBomCsv,
  buildOdooBomResponse,
  buildOdooComponentProductVals,
  buildOdooEcoDiff,
  buildOdooMrpBomVals,
  buildOdooProductTemplateVals,
  parseOdooBomPayload,
} from './odoo'

describe('packages/core/integrations：Odoo PLM 与 Jira/Confluence 协议适配器', () => {
  it('Odoo mrp.bom 入站解析、出站标准化产品/BOM 载荷与标准导入 CSV 生成', () => {
    const rows = parseOdooBomPayload({
      bom_code: 'PCBA-CTRL-01',
      product_name: 'Main Controller PCBA',
      lines: [
        { line_id: 101, product_code: 'C-100N', manufacturer_pn: 'GRM188R71C104KA01D', description: '100nF 0603', package: '0603', product_qty: 12, refdes: 'C1-C12' },
        { line_id: 102, description: 'Custom Power IC', product_qty: '2', refdes: 'U1,U2' },
      ],
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ rowNo: 1, customerPartNumber: 'C-100N', manufacturerPN: 'GRM188R71C104KA01D', qty: 12, externalLineId: '101' })

    const odooRes = buildOdooBomResponse({
      code: 'PCBA-CTRL-01',
      productName: 'Main Controller PCBA',
      version: 'V2.0',
      lines: [
        {
          rowNo: 1,
          refdes: 'C1-C12',
          customerPartNumber: 'C-100N',
          manufacturerPN: 'GRM188R71C104KA01D',
          description: '100nF 0603',
          packageRaw: '0603',
          qty: 12,
          externalLineId: '101',
          matched: true,
          materialCode: 'MAT-CAP-100N',
          normalizedName: '贴片电容 100nF 16V X7R 0603',
          manufacturer: 'MURATA',
          resolvedManufacturerPN: 'GRM188R71C104KA01D',
          resolvedPackage: '0603',
          category: '电容',
          lifecycleStatus: 'active',
          score: 100,
          confidence: 'high',
        },
        {
          rowNo: 2,
          refdes: 'U1,U2',
          customerPartNumber: '',
          manufacturerPN: '',
          description: 'Custom Power IC',
          packageRaw: '',
          qty: 2,
          externalLineId: '102',
          matched: false,
          materialCode: '',
          normalizedName: '',
          manufacturer: '',
          resolvedManufacturerPN: '',
          resolvedPackage: '',
          category: '',
          lifecycleStatus: '',
          score: 0,
          confidence: 'unmatched',
          unmatchedReason: 'no_pn_in_library',
        },
      ],
    })

    expect(odooRes.schema).toBe('odoo.mrp.bom.v1')
    expect(odooRes.summary).toEqual({ total_lines: 2, matched_lines: 1, unmatched_lines: 1, match_rate_pct: 50 })
    expect(odooRes.products_to_upsert).toHaveLength(1)
    expect(odooRes.products_to_upsert[0]?.default_code).toBe('MAT-CAP-100N')
    // Odoo 17 / 18 的 product.template.type 只有 consu / service，旧值 'product' 会被拒绝
    expect(odooRes.products_to_upsert[0]?.type).toBe('consu')
    expect(odooRes.bom_line_ids[0]?.product_default_code).toBe('MAT-CAP-100N')
    expect(odooRes.bom_line_ids[1]?.product_default_code).toBeNull()

    const csv = buildOdooBomCsv(odooRes)
    const csvLines = csv.split('\n')
    expect(csvLines).toHaveLength(3)
    expect(csvLines[0]).toContain('bom_line_ids/product_id/default_code')
    expect(csvLines[1]).toContain('MAT-CAP-100N')
    expect(csvLines[2]).toContain('"U1,U2"')
  })

  it('写入 Odoo 的值符合 17 / 18 的必填项与取值：product_tmpl_id 必带、子件按 consu 建、更新时先清空原有行', () => {
    const payload = buildOdooBomResponse({
      code: 'PCBA-CTRL-01',
      productName: 'Main Controller PCBA',
      lines: [
        {
          rowNo: 1,
          refdes: 'C1-C12',
          customerPartNumber: 'C-100N',
          manufacturerPN: 'GRM188R71C104KA01D',
          description: '100nF 0603',
          packageRaw: '0603',
          qty: 12,
          matched: true,
          materialCode: 'MAT-CAP-100N',
          normalizedName: '贴片电容 100nF 16V X7R 0603',
          manufacturer: 'MURATA',
          resolvedManufacturerPN: 'GRM188R71C104KA01D',
          resolvedPackage: '0603',
          category: '电容',
          lifecycleStatus: 'active',
          score: 100,
          confidence: 'high',
        },
        {
          rowNo: 2,
          refdes: 'U1',
          customerPartNumber: '',
          manufacturerPN: '',
          description: 'Custom Power IC',
          packageRaw: '',
          qty: 2,
          matched: false,
          materialCode: '',
          normalizedName: '',
          manufacturer: '',
          resolvedManufacturerPN: '',
          resolvedPackage: '',
          category: '',
          lifecycleStatus: '',
          score: 0,
          confidence: 'unmatched',
          unmatchedReason: 'no_pn_in_library',
        },
      ],
    })
    const ids = { productTmplId: 7001, componentProductIdByCode: { 'MAT-CAP-100N': 5001 } }

    expect(buildOdooProductTemplateVals(payload)).toEqual({ name: 'Main Controller PCBA', default_code: 'PCBA-CTRL-01', type: 'consu' })
    expect(buildOdooComponentProductVals(payload.products_to_upsert[0]!)).toEqual({
      name: '贴片电容 100nF 16V X7R 0603',
      default_code: 'MAT-CAP-100N',
      type: 'consu',
    })

    // 新建：mrp.bom 必带 product_tmpl_id；未匹配的行没有物料，不写入
    expect(buildOdooMrpBomVals(payload, ids)).toEqual({
      product_tmpl_id: 7001,
      code: 'PCBA-CTRL-01',
      type: 'normal',
      product_qty: 1,
      bom_line_ids: [[0, 0, { product_id: 5001, product_qty: 12, sequence: 10 }]],
    })

    // 更新已有 BOM：先清空原有行，保证与 AutoBOM 的结果完全一致
    const updated = buildOdooMrpBomVals(payload, ids, { replaceLines: true })
    expect(updated.bom_line_ids).toHaveLength(2)
    expect(updated.bom_line_ids[0]).toEqual([5, 0, 0])
    expect(updated.product_tmpl_id).toBe(7001)

    // 子件 ID 还没解析到时该行被跳过，而不是写入无效的 product_id
    expect(buildOdooMrpBomVals(payload, { productTmplId: 7001, componentProductIdByCode: {} }).bom_line_ids).toEqual([])
  })

  it('Odoo mrp.eco 换版差异映射：输出 add / remove / update / refdes_move', () => {
    const diff = diffBomVersions(
      [
        { rowId: 'b1', rowNo: 1, refdes: 'R1,R2', manufacturerPN: 'RC0603-10K', description: '10K', packageRaw: '0603', qty: 2 },
        { rowId: 'b2', rowNo: 2, refdes: 'C1', manufacturerPN: 'C-OLD', description: '1uF', packageRaw: '0603', qty: 1 },
      ],
      [
        { rowId: 't1', rowNo: 1, refdes: 'R1,R2,R3', manufacturerPN: 'RC0603-10K', description: '10K', packageRaw: '0603', qty: 3 },
        { rowId: 't2', rowNo: 2, refdes: 'U5', manufacturerPN: 'STM32F407', description: 'MCU', packageRaw: 'LQFP100', qty: 1 },
      ],
    )
    const eco = buildOdooEcoDiff(diff.entries)
    expect(eco.some((c) => c.change_type === 'update' && c.qty_delta === 1)).toBe(true)
    expect(eco.some((c) => c.change_type === 'add' && c.manufacturer_pn === 'STM32F407')).toBe(true)
    expect(eco.some((c) => c.change_type === 'remove' && c.manufacturer_pn === 'C-OLD')).toBe(true)
  })

  it('Jira REST v3 ADF 载荷与 Confluence Storage XHTML 防 XSS 转义', () => {
    const jira = buildJiraIssuePayload({
      projectKey: 'HW',
      bomVersionLabel: 'PCBA-V2.xlsx',
      customerName: 'Acme Corp',
      reviewPriority: 'urgent',
      totalRows: 10,
      matchedRows: 8,
      unmatchedRows: 2,
      reviewUrl: 'https://bom.example.com/review/123',
      unmatchedItems: [
        { rowNo: 4, refdes: 'U9', manufacturerPN: 'CUSTOM-IC', description: 'PMIC', packageRaw: 'QFN', reason: 'no_pn_in_library' },
      ],
    })
    expect(jira.fields.project.key).toBe('HW')
    expect(jira.fields.priority.name).toBe('Highest')
    expect(jira.fields.labels).toContain('autobom')
    expect(jira.fields.description.type).toBe('doc')

    const xhtml = buildConfluencePageHtml({
      bomVersionLabel: '<script>alert(1)</script>',
      customerName: 'Acme & Co',
      generatedAtIso: '2026-12-03T06:00:00Z',
      bomUrl: 'https://bom.example.com/bom/123',
      totalRows: 1,
      matchedRows: 1,
      unmatchedRows: 0,
      confidence: { high: 1, medium: 0, low: 0 },
      resolvedRows: [
        { rowNo: 1, refdes: 'C1', manufacturerPN: 'GRM188', materialCode: 'MAT-1', normalizedName: '100nF <X7R>', manufacturer: 'MURATA', qty: 4, score: 99 },
      ],
      unmatchedRowsList: [],
    })
    expect(xhtml).not.toContain('<script>')
    expect(xhtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(xhtml).toContain('Acme &amp; Co')
    expect(xhtml).toContain('MAT-1')
  })
})
