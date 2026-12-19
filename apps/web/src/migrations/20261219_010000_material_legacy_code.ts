import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 物料编码换成 AB 格式（清单第 194 节，需求 R1 的存量数据部分）：物料库里不允许出现特定企业的真实物料编号。
// materials 加一列 legacy_code（varchar，带索引，不设唯一——它不是键，只用来按原编号查找与认领），并把存量修正：
//   - material_code 已是 AB 编号的行不动；
//   - 其余每行按规则换出 AB 编号写进 material_code，原编号写进 legacy_code：
//       · 纯数字 → AB + 左补零到 11 位（本来不短于 11 位的照原样接在 AB 后）；
//       · 其它（带字母或符号）→ 按 library_order（空值在后）、id 的顺序分配 AB9 顺序号
//         （AB + 90000000000 + n，起点取库里已有的最大 AB9 编号的下一个）。
// 之后的写入由应用负责：物料库快速导入按 @autobom/core 的同一规则换出 AB 编号（services/imports/materials.ts）。
// 后台手工新建或修改物料、物料变更申请里改编码，这一版还不强制——填什么存什么，记在已知限制里
//
// 规则的算法是 @autobom/core 的 abMaterialCodeOf / sequentialAbMaterialCode 的冻结副本：迁移一经发布不再随
// 应用代码演进（与 material_parameter_package_key 迁移同一做法）。改了算法要配一条新的迁移重新回填。
//
// 撞号在这里让迁移失败，而不是悄悄改写别人：恰好 11 位、以 9 开头的纯数字原编号换出的 AB 编号与顺序号区间
// 重合；只差前导零的两条原编号也换出同一个 AB 编号。修正之后如果有两行落到同一个 material_code（唯一约束），
// 打印全部撞号的行并中止（迁移在事务里跑，中止即整体回滚，列与索引也不留）。
//
// down 把 legacy_code 非空的行的 material_code 改回 legacy_code 再删列。还原时若两行的原编号相同
// （这一列不设唯一，可能出现），唯一约束会让 down 失败——按原编号还原是事实状态，留给人工处理，不在迁移里改写。
// down 之后重新 up 时顺序号按当时的库重新分配（编号不保证与上一次相同），唯一性仍然成立。

// —— 以下到文件结尾是 @autobom/core 规则的冻结副本 ——

const AB_MATERIAL_CODE_PATTERN = /^AB\d{11,}$/
const AB_MATERIAL_CODE_SEQUENTIAL_BASE = 90000000000
// 顺序号的形状：AB9 + 10 位数字。库里按它筛已有的顺序号（核心包的 AB_MATERIAL_CODE_SEQUENTIAL_PATTERN 的同一份）
const AB_MATERIAL_CODE_SEQUENTIAL_PATTERN = /^AB9[0-9]{10}$/

const sequentialAbMaterialCode = (n: number): string => `AB${AB_MATERIAL_CODE_SEQUENTIAL_BASE + n}`

const abMaterialCodeOf = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const upper = trimmed.toUpperCase()
  if (AB_MATERIAL_CODE_PATTERN.test(upper)) return upper
  if (/^\d+$/.test(trimmed)) return `AB${trimmed.padStart(11, '0')}`
  return null
}

// —— 冻结副本结束 ——

type MaterialRow = { id: string; material_code: string; library_order: number | null }
type MaterialFill = { id: string; code: string; legacy: string }

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "materials" ADD COLUMN "legacy_code" varchar;
  `)
  await db.execute(sql`
    CREATE INDEX "materials_legacy_code_idx" ON "materials" USING btree ("legacy_code");
  `)

  // 全表分批收集要修正的行（先算后写：撞号核对要对着「还没有任何行被改过」的库做）
  const rows: MaterialRow[] = []
  const batchSize = 5000
  let lastId = '00000000-0000-0000-0000-000000000000'
  for (;;) {
    const batch = (await db.execute(sql`
      select id, material_code, library_order from materials
      where id > ${lastId}::uuid order by id limit ${batchSize}
    `)).rows as MaterialRow[]
    if (batch.length === 0) break
    rows.push(...batch)
    lastId = batch[batch.length - 1].id
  }

  const fills: MaterialFill[] = []
  const sequentialRows: MaterialRow[] = []
  for (const row of rows) {
    const code = abMaterialCodeOf(row.material_code)
    // 已经是 AB 编号的行不动（大小写不敏感识别，原样大写后与库里一致时跳过）
    if (code !== null && code === row.material_code) continue
    if (code) fills.push({ id: row.id, code, legacy: row.material_code })
    else sequentialRows.push(row)
  }

  // 顺序号行按 library_order（空值在后）、id 排序分配；起点取库里已有的最大 AB9 编号的下一个。
  // 这次换算出来的编号里落进顺序号区间的也算「已有」（恰好 11 位、以 9 开头的纯数字原编号补零后就是顺序号的形状）：
  // 它们马上写进 material_code，顺序号要让开，否则下面的撞号核对会中止迁移
  if (sequentialRows.length > 0) {
    const maxRow = (await db.execute(sql`
      select max(material_code) as max_code from materials where material_code ~ ${AB_MATERIAL_CODE_SEQUENTIAL_PATTERN.source}
    `)).rows as Array<{ max_code: string | null }>
    let highest = maxRow[0]?.max_code ?? ''
    for (const fill of fills) {
      if (AB_MATERIAL_CODE_SEQUENTIAL_PATTERN.test(fill.code) && fill.code > highest) highest = fill.code
    }
    // AB9 编号都是同一个长度，按字面比就是按数值比
    let next = (highest ? Number.parseInt(highest.slice(2), 10) : AB_MATERIAL_CODE_SEQUENTIAL_BASE - 1) - AB_MATERIAL_CODE_SEQUENTIAL_BASE + 1
    sequentialRows.sort((a, b) => {
      const orderA = a.library_order ?? Number.POSITIVE_INFINITY
      const orderB = b.library_order ?? Number.POSITIVE_INFINITY
      return orderA - orderB || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    })
    for (const row of sequentialRows) fills.push({ id: row.id, code: sequentialAbMaterialCode(next++), legacy: row.material_code })
  }

  // 撞号核对：目标 material_code 与库里既有行（id 不同）或彼此之间重复时，打印全部撞号的行并中止。
  // 迁移整体跑在事务里，throw 即回滚，列与索引也不留
  const byCode = new Map<string, MaterialFill[]>()
  for (const fill of fills) {
    const list = byCode.get(fill.code) ?? []
    list.push(fill)
    byCode.set(fill.code, list)
  }
  const targets = [...byCode.keys()]
  const existing = new Map<string, string[]>()
  for (let offset = 0; offset < targets.length; offset += 5000) {
    // drizzle 会把数组参数展开成 in 列表（每个元素一个绑定参数），分批控制参数个数
    const found = (await db.execute(sql`
      select id, material_code from materials where material_code in ${targets.slice(offset, offset + 5000)}
    `)).rows as Array<{ id: string; material_code: string }>
    for (const row of found) existing.set(row.material_code, [...(existing.get(row.material_code) ?? []), row.id])
  }
  const conflicts: string[] = []
  for (const [code, list] of byCode) {
    if (list.length > 1) {
      for (const fill of list) conflicts.push(`material_id=${fill.id} 原编号=${fill.legacy} → ${code}（与 material_id=${list.filter((other) => other.id !== fill.id).map((other) => other.id).join(', ')} 撞号）`)
      continue
    }
    const otherIds = (existing.get(code) ?? []).filter((id) => id !== list[0].id)
    if (otherIds.length > 0) conflicts.push(`material_id=${list[0].id} 原编号=${list[0].legacy} → ${code}（库里已有同编号行 material_id=${otherIds.join(', ')}）`)
  }
  if (conflicts.length > 0) {
    console.error(`[material_legacy_code] 修正后 ${conflicts.length} 行会落到同一个 material_code，迁移中止：`)
    for (const line of conflicts) console.error(`[material_legacy_code] ${line}`)
    throw new Error('materials 的 AB 编号修正出现撞号：请先人工处理上面列出的行（打印的是 id 与原编号），再重跑迁移。')
  }

  // 分批写回：material_code 换成 AB 编号，原编号进 legacy_code
  for (let offset = 0; offset < fills.length; offset += batchSize) {
    const group = fills.slice(offset, offset + batchSize)
    const payload = JSON.stringify(group)
    await db.execute(sql`
      update materials as material set material_code = fills.code, legacy_code = fills.legacy
      from jsonb_to_recordset(${payload}::jsonb) as fills(id uuid, code varchar, legacy varchar)
      where material.id = fills.id
    `)
  }
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    update materials set material_code = legacy_code where legacy_code is not null;
  `)
  await db.execute(sql`
    DROP INDEX IF EXISTS "materials_legacy_code_idx";
  `)
  await db.execute(sql`
    ALTER TABLE "materials" DROP COLUMN IF EXISTS "legacy_code";
  `)
}
