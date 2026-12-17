import { APIError } from 'payload'
import type { CollectionBeforeValidateHook } from 'payload'

import { translatorOf } from '@/i18n/language'
import type { Customer } from '@/payload-types'

// 客户编码缺省时的生成规则：纯 ASCII 名称取大写原文；中文名称生成 CUST-{4 位随机}
const generatedCode = (name: string) => (/^[\x21-\x7E]+$/.test(name) ? name.toUpperCase() : `CUST-${Math.random().toString(36).slice(2, 6).toUpperCase()}`)

// 新建客户时的两件事，后台表单、页内直建客户与接口共用：编码没填就按名称生成；客户名不允许大小写不敏感的重复。
// 只管有人操作的新建——历史迁移与种子脚本不带操作人，数据照原样导入
export const prepareCustomer: CollectionBeforeValidateHook<Customer> = async ({ data, operation, req }) => {
  const next = data as Record<string, unknown>
  const name = typeof next.name === 'string' ? next.name.trim() : ''
  if (name) next.name = name

  // 编码是必填项：要在字段校验之前补上
  if (name && !String(next.code ?? '').trim()) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = generatedCode(name)
      const taken = await req.payload.count({ collection: 'customers', where: { code: { equals: candidate } }, overrideAccess: true, req })
      if (taken.totalDocs === 0) {
        next.code = candidate
        break
      }
    }
  }

  if (operation === 'create' && name && req.user) {
    // like 在数据库里是不分大小写的匹配（equals 区分大小写），再在内存里比一次，避免把「ABC」和「abc」当成两个客户
    const existing = await req.payload.find({ collection: 'customers', where: { name: { like: name } }, limit: 50, depth: 0, overrideAccess: true, req })
    // 报错里写库里那个客户的名字（可能是另一种大小写）
    const clash = existing.docs.find((doc) => doc.name.toLowerCase() === name.toLowerCase())
    if (clash) {
      throw new APIError(translatorOf(req)('adm.customer.reason.duplicate', { name: clash.name }), 422)
    }
  }

  return data
}
