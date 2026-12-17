import { z } from 'zod'

// Odoo mrp.bom 载荷的入参形状：同步（POST /api/v1/integrations/odoo/convert-bom）与异步
// （POST /api/v1/integrations/odoo/convert-bom/async）两条转化接口共用——字段与行结构完全一致。
// 改这里两处接口同时生效；行数上限不在这里（同步的超限沿用 413，见 ODOO_SYNC_MAX_LINES）
export const odooBomLineSchema = z.object({
  line_id: z.union([z.string(), z.number()]).optional(),
  product_code: z.string().nullable().optional(),
  manufacturer_pn: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  package: z.string().nullable().optional(),
  product_qty: z.union([z.number(), z.string()]).nullable().optional(),
  refdes: z.string().nullable().optional(),
  uom: z.string().nullable().optional(),
  layer: z.string().nullable().optional(),
})

// 同步转化要在请求里等匹配跑完，单次最多这么多行；行数更多的走异步接口（后台流水线，上限见 ASYNC_CONVERT_MAX_ROWS）
export const ODOO_SYNC_MAX_LINES = 500

export const odooBomSchema = () =>
  z.object({
    bom_code: z.string().optional(),
    product_code: z.string().optional(),
    product_name: z.string().optional(),
    version: z.string().optional(),
    type: z.enum(['normal', 'phantom']).optional(),
    product_qty: z.number().positive().optional(),
    eco_id: z.union([z.string(), z.number()]).nullable().optional(),
    lines: z.array(odooBomLineSchema).min(1),
  })

// 两条接口都要指明客户：给 ID 或编码
export const odooCustomerRefine = {
  message: '请提供 customerId 或 customerCode',
  test: (value: { customerId?: string; customerCode?: string }) => Boolean(value.customerId || value.customerCode),
} as const
