import { getDbPool } from '@/lib/db/pool'

export type CustomerTruthCount = { id: string; name: string; count: number }

// 客户真值组计数：结构化 customer 命中的直接计数；未回填客户的存量记录按签名前缀（客户名）归入同名客户。
// 只统计启用中的客户。查询失败由调用方兜成空数组
export const loadCustomerTruthCounts = async (): Promise<CustomerTruthCount[]> => {
  const pool = getDbPool()
  const [customers, byCustomer, byPrefix] = await Promise.all([
    pool.query<{ id: string; name: string }>('SELECT id, name FROM customers WHERE status = $1 ORDER BY name', ['active']),
    pool.query<{ customer_id: string; n: string }>(
      'SELECT customer_id, count(*) as n FROM truth_records WHERE customer_id IS NOT NULL GROUP BY customer_id',
    ),
    pool.query<{ prefix: string; n: string }>(
      `SELECT split_part(input_signature, '|', 1) as prefix, count(*) as n
         FROM truth_records WHERE customer_id IS NULL GROUP BY 1`,
    ),
  ])

  const counts = new Map<string, number>()
  for (const row of byCustomer.rows) counts.set(row.customer_id, Number(row.n))
  for (const row of byPrefix.rows) {
    const matched = customers.rows.find((customer) => customer.name === row.prefix)
    if (matched) counts.set(matched.id, (counts.get(matched.id) || 0) + Number(row.n))
  }

  return customers.rows.map((customer) => ({ ...customer, count: counts.get(customer.id) || 0 }))
}
