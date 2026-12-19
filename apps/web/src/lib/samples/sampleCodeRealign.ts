// 示例数据包的物料编号换过一次（清单第 194 节：AB + 11 位分段顺序号）。已经载入过旧示例包的库（线上的演示库就是）升级时，
// 旧的示例编号由迁移按规则换成另一组 AB 编号，与示例包现在的编号不一样；这时再跑 seed:demo，会按新编号把同一只料再建一遍。
// 所以 seed:demo 在导入之前先做一次「换号」：按制造商料号把库里的行与示例包里的行对上，把库里的编号换成示例包现在的编号。
// 这里只做判定（纯函数，不连库），读写库的那一段在 scripts/lib/materialsImport.ts。
//
// 只给 seed:demo 载入示例包时用：真实的物料库里同一个料号有多行是常见的，不能按料号合并——
// 所以两边的料号都必须唯一才换；示例包的编号已经被别的行占用时也不换（交回给导入按编号 upsert）。

export type SampleCodeRecord = {
  materialCode: string
  manufacturerPN?: string
}

export type SampleCodeRow = {
  id: string
  materialCode: string
  manufacturerPn: string | null
}

export type SampleCodeRealignPlan = {
  /** 要改的行：按 ID 改成示例包里的编号 */
  renames: Array<{ id: string; from: string; to: string }>
  /** 对上了料号但不改的行与原因 */
  skipped: Array<{ id: string; reason: SampleCodeRealignSkipReason }>
}

export type SampleCodeRealignSkipReason =
  /** 示例包里同一个料号对着不止一个编号 */
  | 'pack-ambiguous'
  /** 库里同一个料号不止一行 */
  | 'db-ambiguous'
  /** 示例包里的编号已经被库里的另一行占用 */
  | 'code-taken'

export const planSampleCodeRealign = (records: SampleCodeRecord[], rows: SampleCodeRow[]): SampleCodeRealignPlan => {
  // 料号 -> 示例包里对着的编号
  const wanted = new Map<string, Set<string>>()
  for (const record of records) {
    if (!record.manufacturerPN) continue
    const codes = wanted.get(record.manufacturerPN)
    if (codes) codes.add(record.materialCode)
    else wanted.set(record.manufacturerPN, new Set([record.materialCode]))
  }
  // 料号 -> 库里的行
  const byPn = new Map<string, SampleCodeRow[]>()
  for (const row of rows) {
    if (!row.manufacturerPn) continue
    const list = byPn.get(row.manufacturerPn)
    if (list) list.push(row)
    else byPn.set(row.manufacturerPn, [row])
  }
  const taken = new Set(rows.map((row) => row.materialCode))
  const renames: SampleCodeRealignPlan['renames'] = []
  const skipped: SampleCodeRealignPlan['skipped'] = []
  for (const [pn, codes] of wanted) {
    const matches = byPn.get(pn)
    if (!matches) continue
    if (codes.size !== 1) {
      for (const row of matches) skipped.push({ id: row.id, reason: 'pack-ambiguous' })
      continue
    }
    if (matches.length !== 1) {
      for (const row of matches) skipped.push({ id: row.id, reason: 'db-ambiguous' })
      continue
    }
    const to = [...codes][0]
    const row = matches[0]
    if (row.materialCode === to) continue
    if (taken.has(to)) {
      skipped.push({ id: row.id, reason: 'code-taken' })
      continue
    }
    renames.push({ id: row.id, from: row.materialCode, to })
    taken.add(to)
  }
  renames.sort((a, b) => a.id.localeCompare(b.id))
  skipped.sort((a, b) => a.id.localeCompare(b.id))
  return { renames, skipped }
}
