import { APIError } from 'payload'
import type { CollectionBeforeValidateHook, Payload } from 'payload'

import { translatorOf } from '@/i18n/language'
import type { TruthRecord } from '@/payload-types'

import { buildTruthSignature } from './signature'

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

// 关系字段提交上来的可能是 ID，也可能是展开后的对象；这里只取得到客户名称用
const customerNameOf = async (value: unknown, payload: Payload): Promise<string> => {
  if (value && typeof value === 'object' && 'name' in value && typeof value.name === 'string') return value.name
  const id = typeof value === 'string' ? value : value && typeof value === 'object' && 'id' in value ? String(value.id) : ''
  if (!id) return ''
  const customer = await payload.findByID({ collection: 'customers', id, depth: 0, overrideAccess: true }).catch(() => null)
  return customer?.name || ''
}

// 真值记录的「输入签名」不直接录入。后台表单与行内编辑提交的是位号 RE（配合客户、类别、封装），
// 签名由这里统一生成——它是匹配期的唯一依据，格式必须只有一处写法（客户名|位号RE|类别|封装）。
// 导入器直接写签名、请求里不带位号字段，不经过这段逻辑，存量导入数据不受影响。
// 放在 beforeValidate 而不是 beforeChange：签名是必填字段，字段校验要先于它拿到值。
// 注意：新建时 Payload 传给钩子的 originalDoc 是一个空对象而不是 undefined，所以「是不是更新」只能看 operation
export const syncTruthSignature: CollectionBeforeValidateHook<TruthRecord> = async ({ data, originalDoc, operation, req }) => {
  const next = data as Record<string, unknown>
  if (next.refdesPattern === undefined) return data

  const previous = operation === 'update' ? originalDoc : undefined
  // 拒绝原因按后台界面的语言取词
  const t = translatorOf(req)
  const customerName = await customerNameOf(next.customer !== undefined ? next.customer : previous?.customer, req.payload)
  if (!customerName) {
    throw new APIError(t(previous ? 'adm.truth.reason.customerMissingLegacy' : 'adm.truth.reason.customerRequired'), 422)
  }

  const refdesPattern = text(next.refdesPattern)
  if (!refdesPattern) throw new APIError(t('adm.truth.reason.refdesRequired'), 422)

  const inputSignature = buildTruthSignature({
    customerName,
    refdesPattern,
    category: next.category === undefined ? text(previous?.category) : text(next.category),
    packageName: next.package === undefined ? text(previous?.package) : text(next.package),
  })

  // 签名变了才查重：存量数据里有同签名多条的历史记录，只改自己的备注、物料绑定不该被它们挡住
  if (!previous || inputSignature !== previous.inputSignature) {
    const conflict = await req.payload.find({
      collection: 'truth-records',
      where: {
        and: [{ inputSignature: { equals: inputSignature } }, ...(previous?.id ? [{ id: { not_equals: previous.id } }] : [])],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
      req,
    })
    if (conflict.docs[0]) {
      throw new APIError(t('adm.truth.reason.duplicate', { signature: inputSignature }), 422)
    }
  }

  next.inputSignature = inputSignature
  return data
}
