'use client'

import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import React from 'react'

import { useConfig, useDocumentDrawer } from '@payloadcms/ui'

// 真值表上方的客户切换条：每个客户一枚标签，带真值条数，点一下列表只剩这个客户的条目；
// 右侧「新增客户」在抽屉里用 Payload 自己的表单新建，建好后直接切到这个客户。
// 文案由服务端组件按后台语言传进来，条数是服务端取好的整句（函数不能传给客户端组件，守护 clientProps.test.ts 查着）
export const CustomerChips = ({
  canCreate,
  customers,
  labels,
}: {
  canCreate: boolean
  customers: { id: string; name: string; countLabel: string }[]
  labels: { all: string; create: string }
}) => {
  const router = useRouter()
  const params = useSearchParams()
  const { config } = useConfig()
  const listHref = `${config.routes.admin}/collections/truth-records`
  const [CustomerDrawer, CustomerDrawerToggle] = useDocumentDrawer({ collectionSlug: 'customers' })

  // 与 Payload 过滤条件用的地址参数保持一致：where[customer][equals]=<id>
  const filterParam = 'where[customer][equals]'
  const active = params.get(filterParam) ?? ''
  const hrefFor = (id?: string) => (id ? `${listHref}?${encodeURIComponent(filterParam)}=${encodeURIComponent(id)}` : listHref)

  return (
    <div className="ab-chips">
      <Link className={`ab-chips__chip${active ? '' : ' ab-chips__chip--active'}`} href={listHref}>
        {labels.all}
      </Link>
      {customers.map((customer) => (
        <Link
          className={`ab-chips__chip${active === customer.id ? ' ab-chips__chip--active' : ''}`}
          href={hrefFor(customer.id)}
          key={customer.id}
        >
          {customer.name}
          <span className="ab-chips__count">{customer.countLabel}</span>
        </Link>
      ))}
      {canCreate && (
        <span className="ab-chips__side">
          {/* aria-label 自己给：Payload 默认用集合名单复数标签拼「新增 X」，双语标签在那里取不到当前语言 */}
          <CustomerDrawerToggle aria-label={labels.create} className="ab-chips__create">
            {labels.create}
          </CustomerDrawerToggle>
          {/* 建完不跳到客户的整页：留在列表上，由下面的 onSave 切到这个客户的真值 */}
          <CustomerDrawer
            redirectAfterCreate={false}
            onSave={({ doc, operation }) => {
              if (operation === 'create') router.push(hrefFor(String(doc.id)))
            }}
          />
        </span>
      )}
    </div>
  )
}
