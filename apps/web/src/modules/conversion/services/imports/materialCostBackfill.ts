import type { ProcessingFeeList } from '@autobom/core'
import { Client } from 'pg'

import {
  normalizeFeeCode,
  normalizeProcessCategory,
  packageFamilyOf,
  resolveBaseFee,
  splitTotalCost,
} from '@autobom/core'
import {
  firstText,
  MATERIAL_FEE_CODE_HEADERS,
  MATERIAL_INSTALLATION_HEADERS,
  MATERIAL_TOTAL_COST_HEADER,
  totalCostOrNull,
} from '@autobom/importers/shared'

import { loadProcessingFeeListForImport } from './materialFees'

// 存量物料的成本回填（第 197 节 A 路）。升级前的存量物料上，「总成本」「加工费用代码(第二页)」「安装方式(第二页)」
// 三格只在 material_parameters.extra_parameters 这个 JSON 里（键就是那三个列名，与读取器同一份候选键清单），
// 物料表上的新列都是空的。这个服务按核心包的同一套归一（normalizeProcessCategory / packageFamilyOf /
// normalizeFeeCode）与拆分（resolveBaseFee + splitTotalCost，规则清单从 materialFees 取，还没有规则库时按 no-rule）
// 把它们算出来写回。
//
// 幂等：只扫 cost_basis is null 的行；没有这三格的行记成 'none'（两项都空），写完就不再扫——不反复扫同一批。
// 「等有了规则再拆」在这里兑现（评审 P2-2）：规则清单可用时，cost_basis = 'no-rule' 的行也纳入重算——
// 还没有规则库时导入/回填的物料先按总成本记采购成本，清单发布之后按新清单重拆；行上记着上次用的
// cost_rule_version，与本次的清单版本相同就跳过（同一版清单第二遍不再动），换成另一版清单时再重算；
// split / placeholder / none 的行不重算。没有清单（版本为 null）时只扫首次回填的行。
// 分批：每轮取几百行，算完一批写一批；整个调用有轮数上限（默认 40 轮），扫不完剩下的等下一次调用
// （Worker 重启、或 pnpm materials:backfill-costs 手工补跑）。会话级咨询锁：类号另取（1094864722，
// 与物料导入的 1094864721 等已用的都不同），两个 Worker 同时启动只跑一份，后到的等前一个放开再扫。

export const MATERIAL_COST_BACKFILL_LOCK_CLASS_ID = 1094864722
export const MATERIAL_COST_BACKFILL_LOCK = 'material-cost-backfill'

// 批大小与轮数上限：默认每轮 500 行、至多 40 轮（一次调用至多处理 2 万行）
export const MATERIAL_COST_BACKFILL_BATCH_SIZE = 500
export const MATERIAL_COST_BACKFILL_MAX_ROUNDS = 40

export type MaterialCostBackfillRow = {
  id: string
  processCategory: string
  packageFamily: string
  processingFeeCodeRaw: string
  processingFeeCodeKey: string
  libraryTotalCost: number | null
  purchaseCost: number | null
  costBasis: string
  // 拆分依据的留痕（与导入 splitMaterialCosts 同一口径）：用过清单的行记版本；拆分成功的行另记基线规则与基线加工费
  costRuleVersion: string | null
  costSplitRuleId: string | null
  costSplitFee: number | null
}

// 一行的三格 → 物料新列的值（纯函数，单测直接喂 JSON）。fees 为 null（还没有规则库）时按 no-rule 拆。
// 没有三格的行：libraryTotalCost 为 null → splitTotalCost 给 'none'，两项都空
export const materialCostBackfillRowOf = (
  id: string,
  defaultPackage: string | null,
  extraParameters: Record<string, unknown>,
  fees: ProcessingFeeList | null,
): MaterialCostBackfillRow => {
  const installation = firstText(extraParameters, [...MATERIAL_INSTALLATION_HEADERS])
  const feeCodeRaw = firstText(extraParameters, [...MATERIAL_FEE_CODE_HEADERS])
  const feeCodeKey = normalizeFeeCode(feeCodeRaw)
  const libraryTotalCost = totalCostOrNull(extraParameters[MATERIAL_TOTAL_COST_HEADER])
  const resolved = fees
    ? resolveBaseFee(fees, {
        processCategory: normalizeProcessCategory(installation),
        packageKey: defaultPackage,
        feeCodeKey,
      })
    : null
  const split = splitTotalCost(libraryTotalCost, resolved?.feeCNY ?? null)
  const consultedList = fees !== null && (split.status === 'split' || split.status === 'no-rule')
  return {
    id,
    processCategory: normalizeProcessCategory(installation),
    packageFamily: packageFamilyOf(defaultPackage).family,
    processingFeeCodeRaw: feeCodeRaw ?? '',
    processingFeeCodeKey: feeCodeKey,
    libraryTotalCost,
    purchaseCost: split.purchaseCost,
    costBasis: split.status,
    costRuleVersion: consultedList ? fees.version : null,
    costSplitRuleId: split.status === 'split' ? resolved?.ruleId ?? null : null,
    costSplitFee: split.status === 'split' ? resolved?.feeCNY ?? null : null,
  }
}

export type MaterialCostBackfillResult = {
  // 本调用读到的行数与写回的行数
  scanned: number
  updated: number
  // 其中多少行是首次回填（cost_basis 还空着的行）、多少行是重拆 no-rule 的行
  // （规则清单发布之后，把还没有规则库时先按总成本记采购成本的行按新清单重新拆）
  firstFill: number
  noRuleResplit: number
  // 跑了几轮、有没有到轮数上限就停
  rounds: number
  roundsCapped: boolean
  // 调用结束后还剩多少行没处理（扫完为 0）：首次待回填的行，加上清单可用时还等着重拆的 no-rule 行
  remaining: number
  // 用的规则清单版本；null = 还没有发布过规则库（按 no-rule 拆）
  feeListVersion: string | null
}

// 首次回填与重拆共用的筛选条件：cost_basis 还空着的行，加上清单可用时、上次用的清单版本与本次不同的
// no-rule 行（$version 为 null——还没有发布过规则库——时只筛前者）。调用方传入带 $ 的占位符
// （'$1' / '$2'），这里原样嵌入，不能再补一个 $——多一个 $ 在 PostgreSQL 里是美元引用的开始
const scanPredicate = (versionParam: string) =>
  `m.cost_basis is null
               or (${versionParam}::text is not null and m.cost_basis = 'no-rule' and m.cost_rule_version is distinct from ${versionParam}::text)`

export const backfillMaterialCosts = async (
  options: { batchSize?: number; maxRounds?: number; client?: Pick<Client, 'query'> } = {},
): Promise<MaterialCostBackfillResult> => {
  const batchSize = options.batchSize ?? MATERIAL_COST_BACKFILL_BATCH_SIZE
  const maxRounds = options.maxRounds ?? MATERIAL_COST_BACKFILL_MAX_ROUNDS
  // 替身连接（单测用）不归这里管：不 connect、不 end。真实调用自己开一条直连（与物料导入同一做法）
  const client = options.client ?? new Client({ connectionString: process.env.DATABASE_URL })
  const ownsConnection = !options.client
  // 真实调用这里是完整的 Client：替身（只有 query）进来时 ownsConnection 为 false，connect / end 不会被调
  const connectable = client as Client
  let scanned = 0
  let updated = 0
  let firstFill = 0
  let noRuleResplit = 0
  let rounds = 0
  let remaining = 0
  // 规则清单整个调用取一次（与导入同一适配入口）；取不到不影响回填——按 no-rule 拆，也只扫首次回填的行
  let feeList: ProcessingFeeList | null = null
  try {
    if (ownsConnection) await connectable.connect()
    feeList = await loadProcessingFeeListForImport(client)
    // 本次用的清单版本：no-rule 行的「上次用的版本与它不同才重拆」按它比对（null 时不重拆任何 no-rule 行）
    const feeListVersion = feeList?.version ?? null
    // 会话级咨询锁（类号 + 键的哈希）：两个 Worker 同时启动只跑一份，
    // 后到的等前一个放开——那时行大多已处理，重扫也不会重复写
    await client.query('SELECT pg_advisory_lock($1::int, hashtext($2::text))', [MATERIAL_COST_BACKFILL_LOCK_CLASS_ID, MATERIAL_COST_BACKFILL_LOCK])
    try {
      for (; rounds < maxRounds; rounds += 1) {
        const batch = await client.query<{
          id: string
          previous_basis: string | null
          default_package: string | null
          extra_parameters: Record<string, unknown> | null
        }>(
          `select m.id, m.cost_basis as previous_basis, m.default_package, p.extra_parameters
             from materials m
             left join material_parameters p on p.material_id = m.id
            where ${scanPredicate('$2')}
            order by m.id
            limit $1::int`,
          [batchSize, feeListVersion],
        )
        if (batch.rows.length === 0) break

        for (const row of batch.rows) {
          scanned += 1
          if (row.previous_basis === 'no-rule') noRuleResplit += 1
          else firstFill += 1
        }
        const rows = batch.rows.map((row) =>
          materialCostBackfillRowOf(row.id, row.default_package, row.extra_parameters ?? {}, feeList),
        )
        // JSON 的键写成蛇形，与下面 recordset 的列名一一对应（jsonb_to_recordset 按列名取键，驼峰会取不到）
        const payloadJson = JSON.stringify(
          rows.map((row) => ({
            id: row.id,
            process_category: row.processCategory,
            package_family: row.packageFamily,
            processing_fee_code_raw: row.processingFeeCodeRaw,
            processing_fee_code_key: row.processingFeeCodeKey,
            library_total_cost: row.libraryTotalCost,
            purchase_cost: row.purchaseCost,
            cost_basis: row.costBasis,
            cost_rule_version: row.costRuleVersion,
            cost_split_rule_id: row.costSplitRuleId,
            cost_split_fee: row.costSplitFee,
          })),
        )
        // JSON 走绑定参数：格子里的文字是工作簿来的任意内容，直接拼进 SQL 文本会被单引号弄坏；
        // where 与查询同一条件守住并发——批次里有行的口径/版本在写回前被别人改过的，这一批不动它
        const written = await client.query(
          `update materials as m set
             process_category = v.process_category::enum_materials_process_category,
             package_family = v.package_family,
             processing_fee_code_raw = v.processing_fee_code_raw,
             processing_fee_code_key = v.processing_fee_code_key,
             library_total_cost = v.library_total_cost,
             purchase_cost = v.purchase_cost,
             cost_basis = v.cost_basis::enum_materials_cost_basis,
             cost_rule_version = v.cost_rule_version,
             cost_split_rule_id = v.cost_split_rule_id,
             cost_split_fee = v.cost_split_fee,
             updated_at = now()
           from jsonb_to_recordset($1::jsonb) as v(
             id uuid, process_category text, package_family text, processing_fee_code_raw text,
             processing_fee_code_key text, library_total_cost numeric, purchase_cost numeric, cost_basis text,
             cost_rule_version text, cost_split_rule_id text, cost_split_fee numeric
           )
           where m.id = v.id and (${scanPredicate('$2')})`,
          [payloadJson, feeListVersion],
        )
        // 一批里有人没写进（并发下被别的调用先写了）也不停：下一轮的查询自然只取还符合条件的行
        updated += written.rowCount ?? 0
      }
      // 剩余行数在同一连接上数（只读），放开锁之前算好：与查询同一条件
      const counted = await client.query<{ count: string }>(
        `select count(*)::text as count from materials m where ${scanPredicate('$1')}`,
        [feeListVersion],
      )
      remaining = Number(counted.rows[0]?.count ?? 0)
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [MATERIAL_COST_BACKFILL_LOCK_CLASS_ID, MATERIAL_COST_BACKFILL_LOCK])
        .catch(() => undefined)
    }
  } finally {
    if (ownsConnection) await connectable.end()
  }

  return {
    scanned,
    updated,
    firstFill,
    noRuleResplit,
    rounds,
    roundsCapped: rounds >= maxRounds && remaining > 0,
    remaining,
    feeListVersion: feeList?.version ?? null,
  }
}
