import 'dotenv/config'

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { Job } from 'bullmq'
import type { Payload, Where } from 'payload'

import { type BomImportJobData, processBomImport } from '../src/worker/importWorker'
import { getPayloadClient } from '../src/lib/payload'
import { putObject } from '../src/lib/storage/objectStorage'
import { createQuotation, decideQuotation, issueQuotation } from '../src/modules/quotation'
import { decideRows } from '../src/modules/review'
import {
  SAMPLE_BOMS,
  SAMPLE_CUSTOMERS,
  SAMPLE_DIR,
  SAMPLE_MATERIALS,
  SAMPLE_PRICE_LISTS,
  bomFileLabel,
  bomWorkbook,
  libraryPriceOf,
  offersFor,
  randomOf,
  sampleExchangeRates,
  type Offer,
} from './lib/quotationSample'

// 成本与报价的演示数据（阶段 9）：pnpm seed:quotation
//   客户与商务条款 → 价格表 → 物料（缺的才建）与参数 → 价格条目 → 汇率 → 六块板子的 BOM（走真实的导入与匹配流程）
//   → 复核（匹配上的行确认第一候选，DNP / NC 的行忽略）→ 给匹配选中的物料补价格 → 六份报价单（一份接受、一份拒绝、四份草稿）
// 幂等：客户、价格表、物料、条款按编码查到了就不动；价格条目按（价格表，物料）去重；汇率按（币种，日期）去重；
// BOM 按版本标识去重；报价单已有草稿就不重复建。全是编造的数据，不能当真实报价用。
// 需要先有系统管理员账号（pnpm seed:dev）。临时脚本：连库前把表结构同步关掉（这里不碰配置，由 PAYLOAD_DB_PUSH=false 保证）

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

const main = async () => {
  if (process.env.PAYLOAD_DB_PUSH === 'true') throw new Error('PAYLOAD_DB_PUSH=true：演示脚本不推送表结构，请改成 false')
  const payload: Payload = await getPayloadClient()
  const random = randomOf(92611)
  const summary: Record<string, unknown> = {}
  const startedAt = Date.now()

  // 1. 操作人：系统管理员
  const admin = await payload.find({ collection: 'users', where: { email: { equals: 'admin@autobom.local' } }, limit: 1, overrideAccess: true })
  const actor = admin.docs[0]
  if (!actor) throw new Error('找不到 admin@autobom.local：先执行 pnpm seed:dev')

  // 2. 客户（按编码）
  const customers = new Map<string, string>()
  for (const sample of SAMPLE_CUSTOMERS) {
    const found = await payload.find({ collection: 'customers', where: { code: { equals: sample.code } }, limit: 1, overrideAccess: true })
    const existing = found.docs[0]
    if (existing) {
      customers.set(sample.code, String(existing.id))
      continue
    }
    const created = await payload.create({
      collection: 'customers',
      data: { name: sample.name, code: sample.code, aliases: sample.aliases.map((value) => ({ value })), status: 'active', notes: '演示数据（成本与报价）' },
      overrideAccess: true,
    })
    customers.set(sample.code, String(created.id))
  }
  summary.customers = customers.size
  console.error(`[seed] customers done at ${Date.now() - startedAt}ms`)

  // 3. 价格表（按编码）
  const lists = new Map<string, string>()
  for (const sample of SAMPLE_PRICE_LISTS) {
    const found = await payload.find({ collection: 'price-lists', where: { code: { equals: sample.code } }, limit: 1, overrideAccess: true })
    const existing = found.docs[0]
    if (existing) {
      lists.set(sample.code, String(existing.id))
      continue
    }
    const created = await payload.create({
      collection: 'price-lists',
      data: {
        code: sample.code,
        name: sample.name,
        kind: sample.kind,
        supplier: sample.supplier,
        customer: sample.customerCode ? customers.get(sample.customerCode) : null,
        currency: sample.currency,
        effectiveFrom: sample.effectiveFrom ? new Date(`${sample.effectiveFrom}T00:00:00.000Z`).toISOString() : null,
        effectiveTo: sample.effectiveTo ? new Date(`${sample.effectiveTo}T23:59:59.000Z`).toISOString() : null,
        status: sample.status,
        source: 'mock',
        notes: '演示数据（成本与报价）',
      },
      overrideAccess: true,
    })
    lists.set(sample.code, String(created.id))
  }
  summary.priceLists = lists.size
  console.error(`[seed] priceLists done at ${Date.now() - startedAt}ms`)

  // 4. 物料（缺的才建）与参数
  const allCodes = SAMPLE_MATERIALS.map((material) => material.code)
  const existingCodes = new Set<string>()
  for (let offset = 0; offset < allCodes.length; offset += 300) {
    const found = await payload.find({ collection: 'materials', where: { materialCode: { in: allCodes.slice(offset, offset + 300) } }, limit: 300, depth: 0, overrideAccess: true })
    for (const doc of found.docs) existingCodes.add(doc.materialCode)
  }
  let materialsCreated = 0
  for (const material of SAMPLE_MATERIALS) {
    if (existingCodes.has(material.code)) continue
    const created = await payload.create({
      collection: 'materials',
      data: {
        materialCode: material.code,
        normalizedName: material.name,
        category: material.category,
        manufacturer: material.manufacturer,
        manufacturerPN: material.mpn,
        defaultPackage: material.pkg,
        lifecycleStatus: material.lifecycle,
        isActive: true,
        libraryOrder: 900000 + materialsCreated,
      },
      overrideAccess: true,
    })
    materialsCreated += 1
    existingCodes.add(material.code)
    // 参数行：给「只写描述、不写料号」的 BOM 行一条按参数找到物料的路
    if (material.params && Object.keys(material.params).length > 0) {
      await payload.create({
        collection: 'material-parameters',
        data: {
          material: String(created.id),
          category: material.category,
          package: material.pkg,
          resistance: String(material.params.resistance || ''),
          capacitance: String(material.params.capacitance || ''),
          inductance: String(material.params.inductance || ''),
          tolerance: String(material.params.tolerance || ''),
          voltage: String(material.params.voltage || ''),
          power: String(material.params.power || ''),
        },
        overrideAccess: true,
      })
    }
    await payload.create({
      collection: 'material-aliases',
      data: { material: String(created.id), aliasType: 'manufacturerPN', aliasValue: material.mpn, vendorName: material.manufacturer, isPrimary: true },
      overrideAccess: true,
    })
  }
  summary.materialsCreated = materialsCreated
  console.error(`[seed] materialsCreated done at ${Date.now() - startedAt}ms`)
  // 物料 ID 表
  const materialIds = new Map<string, string>()
  for (let offset = 0; offset < allCodes.length; offset += 300) {
    const found = await payload.find({ collection: 'materials', where: { materialCode: { in: allCodes.slice(offset, offset + 300) } }, limit: 300, depth: 0, overrideAccess: true })
    for (const doc of found.docs) materialIds.set(doc.materialCode, String(doc.id))
  }

  // 5. 价格条目：按（价格表，物料）去重
  let itemsCreated = 0
  const existingPairs = new Set<string>()
  for (const listId of lists.values()) {
    for (let page = 1; ; page += 1) {
      const found = await payload.find({ collection: 'price-items', where: { priceList: { equals: listId } }, limit: 500, page, depth: 0, overrideAccess: true })
      for (const doc of found.docs) existingPairs.add(`${listId}:${relationId(doc.material)}`)
      if (!found.hasNextPage) break
    }
  }
  // 写一组价格条目（阶梯 = 物料自己的折扣 × 来源的系数；只按制造商 PN 的条目不关联物料，按 PN 也能找到）。按（价格表，物料）去重
  const addOffers = async (input: {
    materialId: string
    materialCode: string
    mpn: string
    unit: string
    basePrice: number
    tiers: Array<[number, number]>
    offers: Offer[]
  }) => {
    let created = 0
    for (const offer of input.offers) {
      const listId = lists.get(offer.list) as string
      if (!listId || existingPairs.has(`${listId}:${input.materialId}`)) continue
      const list = SAMPLE_PRICE_LISTS.find((item) => item.code === offer.list) as (typeof SAMPLE_PRICE_LISTS)[number]
      const tiers = (offer.tiers ?? input.tiers).map(([minQty, factor]) => ({
        minQty,
        unitPrice: Number((input.basePrice * offer.factor * factor).toFixed(4)),
      }))
      await payload.create({
        collection: 'price-items',
        data: {
          priceList: listId,
          material: offer.mpnOnly ? null : input.materialId,
          materialCode: offer.mpnOnly ? null : input.materialCode,
          manufacturerPN: input.mpn,
          unit: input.unit,
          moq: offer.moq ?? 1000,
          leadTimeDays: offer.leadDays ?? 7,
          effectiveFrom: offer.effectiveFrom ? new Date(`${offer.effectiveFrom}T00:00:00.000Z`).toISOString() : null,
          effectiveTo: null,
          tiers: tiers.length > 0 ? tiers : [{ minQty: 1, unitPrice: Number((input.basePrice * offer.factor).toFixed(4)) }],
          notes: `${list.supplier || list.name}（演示数据）`,
        },
        overrideAccess: true,
      })
      existingPairs.add(`${listId}:${input.materialId}`)
      created += 1
    }
    return created
  }
  for (const material of SAMPLE_MATERIALS) {
    const materialId = materialIds.get(material.code)
    if (!materialId) continue
    // 少数物料（编码以 07 结尾）故意不给价格：演示「缺价」的行
    if (material.code.endsWith('07')) continue
    itemsCreated += await addOffers({
      materialId,
      materialCode: material.code,
      mpn: material.mpn,
      unit: material.unit || 'PCS',
      basePrice: material.basePrice,
      tiers: material.tiers,
      offers: offersFor(material, random),
    })
  }
  summary.priceItemsCreated = itemsCreated
  console.error(`[seed] priceItemsCreated done at ${Date.now() - startedAt}ms`)

  // 6. 汇率：按（币种，日期）去重
  let ratesCreated = 0
  for (const row of sampleExchangeRates()) {
    const found = await payload.find({
      collection: 'exchange-rates',
      where: { and: [{ currency: { equals: row.currency } }, { effectiveOn: { equals: new Date(`${row.effectiveOn}T00:00:00.000Z`).toISOString() } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (found.docs[0]) continue
    await payload.create({
      collection: 'exchange-rates',
      data: { currency: row.currency, rate: row.rate, effectiveOn: new Date(`${row.effectiveOn}T00:00:00.000Z`).toISOString(), source: 'mock' },
      overrideAccess: true,
    })
    ratesCreated += 1
  }
  summary.exchangeRatesCreated = ratesCreated
  console.error(`[seed] exchangeRatesCreated done at ${Date.now() - startedAt}ms`)

  // 7. 商务条款（按客户）
  let profilesCreated = 0
  for (const sample of SAMPLE_CUSTOMERS) {
    const customerId = customers.get(sample.code) as string
    const found = await payload.find({ collection: 'quotation-profiles', where: { customer: { equals: customerId } }, limit: 1, depth: 0, overrideAccess: true })
    if (found.docs[0]) continue
    await payload.create({
      collection: 'quotation-profiles',
      data: {
        customer: customerId,
        currency: sample.currency,
        markupPct: sample.markupPct,
        taxRatePct: sample.taxRatePct,
        validityDays: sample.validityDays,
        incoterm: sample.incoterm,
        paymentTerms: sample.paymentTerms,
        priceList: sample.agreedListCode ? lists.get(sample.agreedListCode) : null,
        notes: '演示数据（成本与报价）',
      },
      overrideAccess: true,
    })
    profilesCreated += 1
  }
  summary.profilesCreated = profilesCreated
  console.error(`[seed] profilesCreated done at ${Date.now() - startedAt}ms`)

  // 8. BOM：按版本标识去重；走真实的导入 + 匹配
  await mkdir(SAMPLE_DIR, { recursive: true })
  const bomIds: string[] = []
  for (const bom of SAMPLE_BOMS) {
    const label = bomFileLabel(bom)
    const found = await payload.find({ collection: 'bom-files', where: { versionLabel: { equals: label } }, limit: 1, depth: 0, overrideAccess: true })
    if (found.docs[0]) {
      bomIds.push(String(found.docs[0].id))
      continue
    }
    const file = path.join(SAMPLE_DIR, label)
    await bomWorkbook(bom).xlsx.writeFile(file)
    const buffer = await readFile(file)
    const stored = await putObject({ type: 'bom', originalFilename: label, buffer, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: {
        filename: stored.filename,
        originalFilename: label,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: stored.size,
        sha256: stored.sha256,
        storageKey: stored.storageKey,
        bucket: stored.bucket,
        uploadedBy: String(actor.id),
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    const customerId = customers.get(bom.customer.code) as string
    const importJob = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: String(storedFile.id),
        sourceHash: stored.sha256,
        status: 'queued',
        retryCount: 0,
        rollbackable: true,
        triggeredBy: String(actor.id),
        stagingStats: { customerId, sampleData: true },
      },
      overrideAccess: true,
    })
    const result = await processBomImport({
      data: { importJobId: importJob.id, storedFileId: storedFile.id, customerId, uploadedBy: String(actor.id) },
      // 与 run-fixture-batch.ts 一样：脚本里没有 BullMQ 的 Job 对象，直接调用处理函数
    } as unknown as Job<BomImportJobData>)
    if (!result.bomFileId) throw new Error(`导入失败：${label}`)
    bomIds.push(result.bomFileId)
    console.log(JSON.stringify({ bom: label, rows: bom.rows.length, imported: result.summary }))
  }

  // 9. 复核：匹配上的行确认第一候选；备注是 DNP / NC 的行忽略（不进报价）。
  //    前两块板子（要发布报价单的）把库里没有料的行也忽略掉——否则还有未处理的行，发布会被拦下；
  //    后四块留着这些行，用来演示「还有行没有匹配结果」的状态
  const reviewStats: Record<string, unknown> = {}
  const chosenMaterials = new Set<string>()
  for (const [index, bomFileId] of bomIds.entries()) {
    const open = await payload.find({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: bomFileId } }, { currentStatus: { in: ['matched', 'needs_review'] } }] }, limit: 5000, depth: 0, overrideAccess: true })
    if (open.docs.length === 0) continue
    const matched: string[] = []
    const dnp: string[] = []
    const unknown: string[] = []
    for (const row of open.docs) {
      const raw = (row.rawData && typeof row.rawData === 'object' ? row.rawData : {}) as Record<string, unknown>
      const remark = String(raw['备注'] || raw['Notes'] || '').toUpperCase()
      if (remark === 'DNP' || remark === 'NC') dnp.push(String(row.id))
      else if (row.currentStatus === 'matched') matched.push(String(row.id))
      else unknown.push(String(row.id))
    }
    if (matched.length > 0) {
      await decideRows(payload, { bomFileId, user: actor, action: 'confirm_top', rowIds: matched })
      // 记下这些行最终选中的物料：下一步要给它们补价格
      const reviews = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { in: matched } }, limit: 5000, depth: 0, overrideAccess: true })
      for (const review of reviews.docs) {
        const materialId = relationId(review.selectedMaterial)
        if (materialId) chosenMaterials.add(materialId)
      }
    }
    if (dnp.length > 0) await decideRows(payload, { bomFileId, user: actor, action: 'ignore_row', rowIds: dnp, comment: 'DNP / NC，不贴' })
    if (index < 2 && unknown.length > 0) await decideRows(payload, { bomFileId, user: actor, action: 'ignore_row', rowIds: unknown, comment: '库里没有这个料，本次不报价' })
    reviewStats[bomFileId] = { confirmed: matched.length, ignored: dnp.length, stillOpen: index < 2 ? 0 : unknown.length }
  }
  summary.review = reviewStats
  console.error(`[seed] review done at ${Date.now() - startedAt}ms`)

  // 9.5 给匹配选中的物料补价格。匹配是按性能参数选的，选中的多半是库里原有的物料（不在样本目录里），
  //     不补的话报价单一大半的行是「缺价」。按类别粗估基准价、套同一套价格表；约 15% 故意不补，留一些「缺价」的行
  let backfilled = 0
  const chosenIds = [...chosenMaterials]
  const priced = new Set<string>()
  const pricedPns = new Set<string>()
  const pnOf = new Map<string, string>()
  for (let offset = 0; offset < chosenIds.length; offset += 300) {
    const ids = chosenIds.slice(offset, offset + 300)
    const materials = await payload.find({ collection: 'materials', where: { id: { in: ids } }, limit: 300, depth: 0, overrideAccess: true })
    const pns = materials.docs.flatMap((doc) => (doc.manufacturerPN ? [String(doc.manufacturerPN).trim()] : []))
    for (const doc of materials.docs) if (doc.manufacturerPN) pnOf.set(String(doc.id), String(doc.manufacturerPN).trim().toUpperCase())
    // 已经有价的物料与制造商料号（各按页取完）
    const queries: Where[] = [{ material: { in: ids } }]
    if (pns.length > 0) queries.push({ manufacturerPN: { in: pns } })
    for (const where of queries) {
      for (let page = 1; ; page += 1) {
        const found = await payload.find({ collection: 'price-items', where, limit: 500, page, depth: 0, overrideAccess: true })
        for (const doc of found.docs) {
          const materialId = relationId(doc.material)
          if (materialId) priced.add(materialId)
          if (doc.manufacturerPN) pricedPns.add(String(doc.manufacturerPN).trim().toUpperCase())
        }
        if (!found.hasNextPage) break
      }
    }
  }
  for (const id of chosenIds) {
    // 这个物料自己有价，或者同一个制造商料号已经有价（样本目录里的同款），就不用补
    if (priced.has(id) || (pnOf.get(id) !== undefined && pricedPns.has(pnOf.get(id) as string))) continue
    const material = await payload.findByID({ collection: 'materials', id, depth: 0, overrideAccess: true }).catch(() => null)
    if (!material) continue
    if (random() < 0.15) continue
    const pricedByCategory = libraryPriceOf(material, random)
    backfilled += await addOffers({
      materialId: id,
      materialCode: material.materialCode,
      mpn: material.manufacturerPN || '',
      unit: 'PCS',
      basePrice: pricedByCategory.sample.basePrice,
      tiers: pricedByCategory.sample.tiers,
      offers: pricedByCategory.offers,
    })
  }
  summary.priceItemsBackfilled = backfilled
  console.error(`[seed] priceItemsBackfilled done at ${Date.now() - startedAt}ms`)

  // 10. 报价单：前四块板子各一份；第一份发布后接受、第二份发布后被拒绝、其余留作草稿
  const quotationIds: string[] = []
  for (const [index, bomFileId] of bomIds.entries()) {
    console.error(`[seed] creating quotation ${index}`)
    const created = await createQuotation(payload, { bomFileId, user: actor, notes: index === 0 ? '首批试产报价，运费另计。' : undefined })
    quotationIds.push(created.id)
    if (index === 0) {
      const quotation = await payload.findByID({ collection: 'quotations', id: created.id, depth: 0, overrideAccess: true })
      await issueQuotation(payload, { id: created.id, user: actor, allowUnpriced: Number(quotation.noPriceCount ?? 0) > 0 })
      await decideQuotation(payload, { id: created.id, user: actor, status: 'accepted' })
    }
    if (index === 1) {
      const quotation = await payload.findByID({ collection: 'quotations', id: created.id, depth: 0, overrideAccess: true })
      await issueQuotation(payload, { id: created.id, user: actor, allowUnpriced: Number(quotation.noPriceCount ?? 0) > 0 })
      await decideQuotation(payload, { id: created.id, user: actor, status: 'rejected' })
    }
  }
  summary.quotations = quotationIds.length

  const outputFile = path.resolve(SAMPLE_DIR, 'seed-summary.json')
  await writeFile(outputFile, JSON.stringify({ seededAt: new Date().toISOString(), ...summary, bomIds, quotationIds }, null, 2), 'utf8')
  console.log(JSON.stringify({ ok: true, ...summary }, null, 2))
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : String(error))
    process.exit(1)
  })
