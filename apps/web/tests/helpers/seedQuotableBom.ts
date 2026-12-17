import type { Pool } from 'pg'
import type { Payload } from 'payload'
import { lockTeardown } from './teardownLock'

// 报价用例的夹具：一份「可以报价」的 BOM——匹配已完成、几行各有状态、物料有价格。
// 不跑真实的导入与匹配，按匹配完成后的样子直接造记录（与 importRollback 用例的 seedBomJob 同一个做法）。
// 每一份夹具用自己的 marker，清理时只按记下来的 ID 删（cleanupQuotableBom）
export type QuotableTrack = {
  users: string[]
  roles: string[]
  customers: string[]
  stored: string[]
  materials: string[]
  priceLists: string[]
  priceItems: string[]
  bomFiles: string[]
  rows: string[]
  runs: string[]
  candidates: string[]
  reviews: string[]
  quotations: string[]
  quotationRuns: string[]
  exchangeRates: string[]
  profiles: string[]
}

export const emptyQuotableTrack = (): QuotableTrack => ({
  users: [], roles: [], customers: [], stored: [], materials: [], priceLists: [], priceItems: [], bomFiles: [], rows: [], runs: [], candidates: [], reviews: [], quotations: [], quotationRuns: [], exchangeRates: [], profiles: [],
})

export type QuotableSeed = {
  customerId: string
  bomFileId: string
  runId: string
  priceListId: string
  // 有价的物料（供应商价：1 个 10 元，100 个以上 8 元）
  pricedMaterialId: string
  // 同一行更便宜的候选（7 元）：降本建议的来源
  cheapMaterialId: string
  // 没有价格的物料
  unpricedMaterialId: string
  // 第一行已确认、有价；第二行已确认、缺价；第三行已匹配待确认；第四行已忽略
  rowIds: { priced: string; unpriced: string; open: string; ignored: string }
}

export const seedQuotableBom = async (
  payload: Payload,
  input: { marker: string; reviewedBy: string; ruleVersionId: string; withReviews?: boolean; customerId?: string; priceListId?: string },
): Promise<{ seed: QuotableSeed; track: QuotableTrack }> => {
  const track = emptyQuotableTrack()
  const { marker, ruleVersionId } = input
  const withReviews = input.withReviews ?? true
  const now = new Date().toISOString()

  const customer = input.customerId
    ? { id: input.customerId }
    : await payload.create({ collection: 'customers', data: { name: `${marker}`, code: `${marker}`, status: 'active' }, overrideAccess: true })
  if (!input.customerId) track.customers.push(String(customer.id))
  const customerId = String(customer.id)

  const storedFile = await payload.create({
    collection: 'stored-files',
    data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 128, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
    overrideAccess: true,
  })
  track.stored.push(String(storedFile.id))

  const priceList =
    input.priceListId !== undefined
      ? { id: input.priceListId }
      : await payload.create({
          collection: 'price-lists',
          data: { code: `${marker}-SUP`, name: `报价用例 ${marker}`, kind: 'supplier', currency: 'CNY', effectiveFrom: '2020-01-01T00:00:00.000Z', status: 'active', source: 'manual' },
          overrideAccess: true,
        })
  if (input.priceListId === undefined) track.priceLists.push(String(priceList.id))

  const material = async (suffix: string, mpn: string) => {
    const created = await payload.create({
      collection: 'materials',
      data: { materialCode: `${marker}-${suffix}`, normalizedName: `贴片电阻 10kΩ 1% 0603 ${suffix}`, category: '贴片电阻', manufacturer: 'Yageo', manufacturerPN: mpn, defaultPackage: '0603', isActive: true },
      overrideAccess: true,
    })
    track.materials.push(String(created.id))
    return String(created.id)
  }
  const pricedMaterialId = await material('A', `${marker}-10K`)
  const cheapMaterialId = await material('C', `${marker}-10K-C`)
  const unpricedMaterialId = await material('B', `${marker}-10K-B`)
  // 价格条目带制造商 PN：同一个 PN 的物料都能按 PN 找到这条价。所以每个物料的 PN 各不相同
  for (const [suffix, materialId, mpn, unitPrice] of [
    ['A', pricedMaterialId, `${marker}-10K`, 10],
    ['C', cheapMaterialId, `${marker}-10K-C`, 7],
  ] as const) {
    const item = await payload.create({
      collection: 'price-items',
      data: {
        priceList: String(priceList.id),
        material: materialId,
        materialCode: `${marker}-${suffix}`,
        manufacturerPN: mpn,
        unit: 'PCS',
        moq: 100,
        leadTimeDays: 7,
        tiers: [
          { minQty: 1, unitPrice },
          { minQty: 100, unitPrice: unitPrice * 0.8 },
        ],
      },
      overrideAccess: true,
    })
    track.priceItems.push(String(item.id))
  }

  const bomFile = await payload.create({
    collection: 'bom-files',
    data: { file: String(storedFile.id), customer: customerId, versionLabel: `${marker}-v1`, hash: marker, parseStatus: 'completed', projectName: `${marker} 项目` },
    overrideAccess: true,
  })
  track.bomFiles.push(String(bomFile.id))

  const rows = {} as QuotableSeed['rowIds']
  const definitions: Array<[keyof QuotableSeed['rowIds'], number, number]> = [
    ['priced', 1, 10],
    ['unpriced', 2, 5],
    ['open', 3, 3],
    ['ignored', 4, 2],
  ]
  for (const [key, rowNo, qty] of definitions) {
    const status = !withReviews ? 'matched' : key === 'open' ? 'matched' : key === 'ignored' ? 'ignored' : 'confirmed'
    const row = await payload.create({
      collection: 'bom-rows',
      data: {
        bomFile: String(bomFile.id),
        customer: customerId,
        rowNo,
        rawData: { rowNo, 位号: `R10${rowNo}`, 数量: qty, 备注: key === 'ignored' ? 'NC' : '' },
        description: '贴片电阻 10kΩ 1% 0603',
        manufacturerPN: `${marker}-10K`,
        qty,
        refdes: `R10${rowNo}`,
        currentStatus: status,
      },
      overrideAccess: true,
    })
    rows[key] = String(row.id)
    track.rows.push(String(row.id))
  }

  const run = await payload.create({
    collection: 'matching-runs',
    data: { bomFile: String(bomFile.id), customer: customerId, ruleVersion: ruleVersionId, status: 'completed' },
    overrideAccess: true,
  })
  track.runs.push(String(run.id))
  // 候选按排名：第一行两个（A、C），第三行一个（B）
  for (const [rowId, materialId, rank] of [
    [rows.priced, pricedMaterialId, 1],
    [rows.priced, cheapMaterialId, 2],
    [rows.open, unpricedMaterialId, 1],
  ] as const) {
    const candidate = await payload.create({
      collection: 'matching-candidates',
      data: { matchingRun: String(run.id), bomRow: rowId, customer: customerId, material: materialId, rank, score: 95 - rank },
      overrideAccess: true,
    })
    track.candidates.push(String(candidate.id))
  }

  if (withReviews) {
    for (const [rowId, action, materialId, comment] of [
      [rows.priced, 'manual_bind', pricedMaterialId, ''],
      [rows.unpriced, 'manual_bind', unpricedMaterialId, ''],
      [rows.ignored, 'ignore_row', '', 'NC，不贴'],
    ] as const) {
      const review = await payload.create({
        collection: 'bom-row-reviews',
        data: { bomRow: rowId, matchingRun: String(run.id), customer: customerId, selectedMaterial: materialId || null, action, comment, reviewedBy: input.reviewedBy, reviewedAt: now },
        overrideAccess: true,
      })
      track.reviews.push(String(review.id))
    }
  }

  return {
    seed: { customerId, bomFileId: String(bomFile.id), runId: String(run.id), priceListId: String(priceList.id), pricedMaterialId, cheapMaterialId, unpricedMaterialId, rowIds: rows },
    track,
  }
}

// 只清理夹具（与用例在它上面建出来的报价单等）的记录：先查出具体 ID，再按 ID 删，放进一个事务。
// 传进来的 track 可以已经并进了别的夹具的 track——按 ID 删，不会碰到别人的数据
export const cleanupQuotableBom = async (pool: Pool, track: QuotableTrack) => {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
    await lockTeardown(client)
    const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
    // 用例在夹具上经真实的服务建出来的记录（确认记录、报价单）不一定都记在 track 里：按行与 BOM 再查一遍，并在一起删
    const quotations = [...track.quotations, ...(await ids('SELECT id FROM quotations WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles]))]
    // 每次计价留下的记录（第 163 节）挂在报价单上，外键非空：要先于报价单删
    const revisions = [...(await ids('SELECT id FROM quotation_revisions WHERE quotation_id = ANY($1::uuid[])', [quotations]))]
    const reviews = [...track.reviews, ...(await ids('SELECT id FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [track.rows]))]
    const candidates = [...track.candidates, ...(await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [track.rows]))]
    const items = [...track.priceItems, ...(await ids('SELECT id FROM price_items WHERE price_list_id = ANY($1::uuid[])', [track.priceLists]))]
    const everything = [
      ...track.users,
      ...track.roles,
      ...track.customers,
      ...track.stored,
      ...track.materials,
      ...track.priceLists,
      ...items,
      ...track.bomFiles,
      ...track.rows,
      ...track.runs,
      ...candidates,
      ...reviews,
      ...quotations,
      ...revisions,
      ...track.quotationRuns,
      ...track.exchangeRates,
      ...track.profiles,
    ]
    await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [track.users, everything])
    await client.query('DELETE FROM quotation_revisions WHERE id = ANY($1::uuid[])', [revisions])
    await client.query('DELETE FROM quotations WHERE id = ANY($1::uuid[])', [quotations])
    await client.query('DELETE FROM quotation_runs WHERE id = ANY($1::uuid[])', [track.quotationRuns])
    await client.query('DELETE FROM quotation_profiles WHERE id = ANY($1::uuid[])', [track.profiles])
    await client.query('DELETE FROM exchange_rates WHERE id = ANY($1::uuid[])', [track.exchangeRates])
    await client.query('DELETE FROM bom_row_reviews WHERE id = ANY($1::uuid[])', [reviews])
    await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
    await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [track.rows])
    await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [track.runs])
    await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [track.bomFiles])
    await client.query('DELETE FROM price_items WHERE id = ANY($1::uuid[])', [items])
    await client.query('DELETE FROM price_lists WHERE id = ANY($1::uuid[])', [track.priceLists])
    await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [track.materials])
    await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [track.stored])
    // 先删账号（它的角色是外键），再删角色的权限与角色
    await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
    await client.query('DELETE FROM roles_permissions WHERE parent_id = ANY($1::uuid[])', [track.roles])
    await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
    await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
