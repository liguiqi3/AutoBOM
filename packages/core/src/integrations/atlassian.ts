// 企业级项目管理与知识库适配层（Jira Cloud REST v3 ADF + Confluence Storage Format XHTML）
// 零运行时依赖，严格转义 XML/HTML 防止存储型 XSS，生成结构化工业工程报告。

export interface JiraBomIssueInput {
  projectKey: string
  issueType?: string
  bomVersionLabel: string
  customerName: string
  reviewPriority?: string
  totalRows: number
  matchedRows: number
  unmatchedRows: number
  reviewUrl: string
  unmatchedItems: Array<{
    rowNo: number
    refdes: string
    manufacturerPN: string
    description: string
    packageRaw: string
    reason: string
  }>
  extraLabels?: string[]
}

const mapPriorityToJira = (priority?: string): string => {
  switch (priority) {
    case 'urgent':
      return 'Highest'
    case 'high':
      return 'High'
    case 'low':
      return 'Low'
    default:
      return 'Medium'
  }
}

export const buildJiraIssuePayload = (input: JiraBomIssueInput) => {
  const matchRatePct = input.totalRows > 0 ? Math.round((input.matchedRows / input.totalRows) * 1000) / 10 : 0
  const summary = `[AutoBOM] ${input.customerName} / ${input.bomVersionLabel} 待复核与补库 (${input.unmatchedRows} 项未匹配)`

  const adfContent: Array<Record<string, unknown>> = [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: `客户：${input.customerName} ｜ BOM：${input.bomVersionLabel}` },
      ],
    },
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: `总行数 ${input.totalRows}，已匹配 ${input.matchedRows}（${matchRatePct}%），待复核/未匹配 ${input.unmatchedRows} 行。`,
        },
      ],
    },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '复核台直达：' },
        {
          type: 'text',
          text: input.reviewUrl,
          marks: [{ type: 'link', attrs: { href: input.reviewUrl } }],
        },
      ],
    },
  ]

  if (input.unmatchedItems.length > 0) {
    adfContent.push({
      type: 'heading',
      attrs: { level: 3 },
      content: [{ type: 'text', text: `未匹配与待补库清单（前 ${Math.min(20, input.unmatchedItems.length)} 项）` }],
    })
    adfContent.push({
      type: 'bulletList',
      content: input.unmatchedItems.slice(0, 20).map((item) => ({
        type: 'listItem',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: `行 #${item.rowNo} [${item.refdes || '-'}] PN: ${item.manufacturerPN || '-'} | 封装: ${item.packageRaw || '-'} | ${item.description || '-'}（原因: ${item.reason || 'no_candidate'}）`,
              },
            ],
          },
        ],
      })),
    })
  }

  return {
    fields: {
      project: { key: input.projectKey },
      issuetype: { name: input.issueType || 'Task' },
      summary: summary.slice(0, 250),
      priority: { name: mapPriorityToJira(input.reviewPriority) },
      labels: [...new Set(['autobom', 'bom-review', ...(input.extraLabels || [])])],
      description: {
        type: 'doc',
        version: 1,
        content: adfContent,
      },
    },
  }
}

const escapeXml = (raw: unknown): string =>
  String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

export interface ConfluenceBomReportInput {
  bomVersionLabel: string
  customerName: string
  generatedAtIso: string
  bomUrl: string
  totalRows: number
  matchedRows: number
  unmatchedRows: number
  confidence: { high: number; medium: number; low: number }
  resolvedRows: Array<{
    rowNo: number
    refdes: string
    manufacturerPN: string
    materialCode: string
    normalizedName: string
    manufacturer: string
    qty: number
    score: number
  }>
  unmatchedRowsList: Array<{
    rowNo: number
    refdes: string
    manufacturerPN: string
    description: string
    packageRaw: string
    reason: string
  }>
  ecoChanges?: Array<{
    change_type: string
    product_code: string
    manufacturer_pn: string
    old_qty: number | null
    new_qty: number | null
    old_refdes: string
    new_refdes: string
  }>
}

export const buildConfluencePageHtml = (input: ConfluenceBomReportInput): string => {
  const matchRatePct = input.totalRows > 0 ? Math.round((input.matchedRows / input.totalRows) * 1000) / 10 : 0
  const parts: string[] = [
    `<p><strong>客户：</strong>${escapeXml(input.customerName)} ｜ <strong>BOM 版本：</strong>${escapeXml(input.bomVersionLabel)} ｜ <strong>生成时间：</strong>${escapeXml(input.generatedAtIso)}</p>`,
    `<p><a href="${escapeXml(input.bomUrl)}">在 AutoBOM 中查看 BOM 详情</a></p>`,
    `<h2>1. 转化与质量概览</h2>`,
    `<table><thead><tr><th>总行数</th><th>已匹配</th><th>未匹配</th><th>匹配率</th><th>高/中/低置信</th></tr></thead><tbody><tr><td>${input.totalRows}</td><td>${input.matchedRows}</td><td>${input.unmatchedRows}</td><td>${matchRatePct}%</td><td>${input.confidence.high} / ${input.confidence.medium} / ${input.confidence.low}</td></tr></tbody></table>`,
  ]

  if (input.unmatchedRowsList.length > 0) {
    parts.push(`<h2>2. 未匹配与待补库清单（${input.unmatchedRowsList.length}）</h2>`)
    parts.push(
      `<table><thead><tr><th>行号</th><th>位号</th><th>原厂料号</th><th>封装</th><th>描述</th><th>未匹配原因</th></tr></thead><tbody>` +
        input.unmatchedRowsList
          .slice(0, 100)
          .map(
            (u) =>
              `<tr><td>${u.rowNo}</td><td>${escapeXml(u.refdes)}</td><td><code>${escapeXml(u.manufacturerPN)}</code></td><td>${escapeXml(u.packageRaw)}</td><td>${escapeXml(u.description)}</td><td>${escapeXml(u.reason)}</td></tr>`,
          )
          .join('') +
        `</tbody></table>`,
    )
  }

  if (input.ecoChanges && input.ecoChanges.length > 0) {
    parts.push(`<h2>3. 换版差异（ECO 变更，共 ${input.ecoChanges.length} 项）</h2>`)
    parts.push(
      `<table><thead><tr><th>变更类型</th><th>客户料号</th><th>原厂料号</th><th>旧数量</th><th>新数量</th><th>旧位号</th><th>新位号</th></tr></thead><tbody>` +
        input.ecoChanges
          .slice(0, 100)
          .map(
            (c) =>
              `<tr><td>${escapeXml(c.change_type)}</td><td><code>${escapeXml(c.product_code)}</code></td><td><code>${escapeXml(c.manufacturer_pn)}</code></td><td>${c.old_qty ?? ''}</td><td>${c.new_qty ?? ''}</td><td>${escapeXml(c.old_refdes)}</td><td>${escapeXml(c.new_refdes)}</td></tr>`,
          )
          .join('') +
        `</tbody></table>`,
    )
  }

  parts.push(`<h2>${input.ecoChanges && input.ecoChanges.length > 0 ? '4' : '3'}. 标准化匹配结果明细（前 ${Math.min(200, input.resolvedRows.length)} 行）</h2>`)
  parts.push(
    `<table><thead><tr><th>行号</th><th>位号</th><th>物料编码</th><th>标准名称</th><th>品牌</th><th>原厂 PN</th><th>数量</th><th>分值</th></tr></thead><tbody>` +
      input.resolvedRows
        .slice(0, 200)
        .map(
          (r) =>
            `<tr><td>${r.rowNo}</td><td>${escapeXml(r.refdes)}</td><td><code>${escapeXml(r.materialCode)}</code></td><td>${escapeXml(r.normalizedName)}</td><td>${escapeXml(r.manufacturer)}</td><td><code>${escapeXml(r.manufacturerPN)}</code></td><td>${r.qty}</td><td>${r.score}</td></tr>`,
        )
        .join('') +
      `</tbody></table>`,
  )

  return parts.join('\n')
}
