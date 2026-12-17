import React from 'react'

import { can } from '@/lib/access/policy'
import { countText, translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import { loadCustomerTruthCounts } from '@/modules/rules'
import type { User } from '@/payload-types'

import { CustomerChips } from './CustomerChips'

// Payload 在列表页渲染插槽组件时会把当前用户与后台语言传进来；属性名在不同位置略有出入，所以几种写法都认
type Props = {
  user?: User | null
  initPageResult?: { user?: User | null; req?: { user?: User | null; i18n?: { language?: string } } }
  i18n?: { language?: string }
}

// 真值表列表上方的客户切换条（服务端部分）：取客户与各自的真值条数，文案按后台语言准备。
// 新建客户是写操作，只对管理人员显示入口；真正的权限校验在集合的访问控制
export const TruthCustomerBar = async ({ user, initPageResult, i18n }: Props) => {
  const account = user ?? initPageResult?.user ?? initPageResult?.req?.user ?? null
  const language = i18n?.language ?? initPageResult?.req?.i18n?.language
  const locale = localeOf(language)
  const customers = await loadCustomerTruthCounts().catch(() => [])

  return (
    <CustomerChips
      canCreate={Boolean(account && can(account, 'customers.write'))}
      // 条数的整句在服务端取好再传（数量是 1 时英文、法文、德文用单数）：函数不能传给客户端组件
      customers={customers.map((customer) => ({ id: customer.id, name: customer.name, countLabel: countText(locale, 'adm.truth.count', customer.count) }))}
      labels={{
        all: translate(locale, 'adm.truth.all'),
        create: translate(locale, 'truth.addCustomer'),
      }}
    />
  )
}
