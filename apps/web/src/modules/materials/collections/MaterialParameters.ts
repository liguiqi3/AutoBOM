import { packageKeyOf } from '@autobom/core'
import type { CollectionConfig } from 'payload'

import { L, N } from '@/lib/payload/labels'

import { assertLibraryWritable, libraryOfParent, libraryRead, libraryWrite } from '../services/libraryAccess'

export const MaterialParameters: CollectionConfig = {
  slug: 'material-parameters',
  labels: N('物料参数', 'Material parameter', 'Material Parameters'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['material', 'category', 'package', 'resistance', 'capacitance', 'updatedAt'],
    listSearchableFields: ['category', 'package'],
    useAsTitle: 'category',
    group: L('主数据', 'Master data'),
  },
  access: {
    create: libraryWrite,
    read: libraryRead,
    update: libraryWrite,
    delete: libraryWrite,
  },
  hooks: {
    beforeValidate: [
      // 库跟着物料走（校验之前补上，访问控制与匹配的查询按它过滤）
      libraryOfParent,
      // 封装键跟着封装走：封装一变就重算；没有碰封装的更新保留原来的键。
      // 键不让外面给：请求里带了键（或者绕过界面只提交键）也按封装重算。物料库整份导入是直接写表，自己补键
      ({ data, originalDoc }) => {
        if (!data) return data
        const packageTouched = Object.prototype.hasOwnProperty.call(data, 'package') && data.package !== undefined
        if (!packageTouched && data.packageKey === undefined) return data
        const raw = packageTouched ? data.package : originalDoc?.package
        data.packageKey = packageKeyOf(raw)
        return data
      },
    ],
    beforeChange: [assertLibraryWritable],
  },
  fields: [
    { name: 'material', label: L('物料', 'Material'), type: 'relationship', relationTo: 'materials', required: true, index: true },
    // 所属物料库：按物料带过来的冗余列。物料库整份导入是直接写表，自己填；参数匹配按它限定在一个库里找
    { name: 'library', label: L('物料库', 'Material library'), type: 'relationship', relationTo: 'material-libraries', index: true, admin: { hidden: true } },
    { name: 'category', label: L('分类', 'Category'), type: 'text', index: true },
    { name: 'package', label: L('封装', 'Package'), type: 'text', index: true },
    {
      // 封装的归一键：匹配按键比封装（只差大小写、分隔符的写法是同一个封装）。原始值 package 原样保留
      name: 'packageKey',
      label: L('封装键', 'Package key'),
      type: 'text',
      index: true,
      admin: { hidden: true },
    },
    { name: 'capacitance', label: L('容量', 'Capacitance'), type: 'text', index: true },
    { name: 'resistance', label: L('阻值', 'Resistance'), type: 'text', index: true },
    { name: 'tolerance', label: L('公差', 'Tolerance'), type: 'text', index: true },
    { name: 'voltage', label: L('电压', 'Voltage'), type: 'text', index: true },
    { name: 'power', label: L('功率', 'Power'), type: 'text', index: true },
    { name: 'inductance', label: L('电感量', 'Inductance'), type: 'text', index: true },
    { name: 'frequency', label: L('频率', 'Frequency'), type: 'text' },
    { name: 'temperature', label: L('温度', 'Temperature'), type: 'text' },
    { name: 'extraParameters', label: L('扩展参数', 'Extra parameters'), type: 'json' },
  ],
}
