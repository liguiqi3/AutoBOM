import { getDbPool } from '@/lib/db/pool'

// 各规则版本的算子条数，一次聚合取完（不随算子总量增长而拉全表）。查询失败由调用方兜成空表
export const loadOperatorCountsByVersion = async (): Promise<Map<string, number>> => {
  const rows = await getDbPool().query<{ rule_version_id: string; n: string }>(
    'SELECT rule_version_id, count(*) as n FROM regex_patterns GROUP BY 1',
  )
  return new Map(rows.rows.map((row) => [row.rule_version_id, Number(row.n)]))
}
