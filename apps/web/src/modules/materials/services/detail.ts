import type { ImportJob, Material, MaterialAlias, MaterialParameter } from '@/payload-types'

import { getPayloadClient } from '@/lib/payload'
import type { User } from '@/payload-types'

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

export type MaterialDetailData = Awaited<ReturnType<typeof loadMaterialDetail>>

// 物料详情：主档 + 标准化参数 + PN 别名（匹配与检索的明细支撑）
export const loadMaterialDetail = async (id: string, user?: User | null) => {
  const payload = await getPayloadClient()
  const material = (await payload.findByID({
    collection: 'materials',
    id,
    user,
    depth: 1,
  }).catch(() => null)) as Material | null
  if (!material) return null

  const [parameters, aliases] = await Promise.all([
    payload.find({
      collection: 'material-parameters',
      user,
      where: { material: { equals: id } },
      limit: 20,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'material-aliases',
      user,
      where: { material: { equals: id } },
      sort: '-createdAt',
      limit: 50,
      overrideAccess: true,
    }),
  ])

  const parameter = (parameters.docs[0] ?? null) as MaterialParameter | null
  const sourceJobId = relationId(material.sourceImportJob)
  // 来源任务按当前用户的读取权限取：物料导入任务对普通用户不可见（取不到就不展示）
  const sourceJob = sourceJobId
    ? ((await payload.findByID({
        collection: 'import-jobs',
        id: sourceJobId,
        user,
        depth: 0,
        overrideAccess: false,
      }).catch(() => null)) as ImportJob | null)
    : null

  return {
    material: {
      id: material.id,
      materialCode: material.materialCode,
      normalizedName: material.normalizedName,
      category: material.category || '',
      manufacturer: material.manufacturer || '',
      manufacturerPN: material.manufacturerPN || '',
      defaultPackage: material.defaultPackage || '',
      lifecycleStatus: material.lifecycleStatus || 'unknown',
      libraryOrder: typeof material.libraryOrder === 'number' ? material.libraryOrder : null,
      isActive: material.isActive !== false,
      // 成本与加工（第 197 节 A 路）：与参数 JSON 同一可见范围——凡是有物料读权限的人都能看到，不另设权限点
      processCategory: material.processCategory ?? null,
      packageFamily: material.packageFamily || '',
      processingFeeCode: { raw: material.processingFeeCode?.raw ?? '', key: material.processingFeeCode?.key ?? '' },
      costBasis: material.costBasis ?? null,
      purchaseCost: typeof material.purchaseCost === 'number' ? material.purchaseCost : null,
      libraryTotalCost: typeof material.libraryTotalCost === 'number' ? material.libraryTotalCost : null,
      costRuleVersion: material.costRuleVersion ?? null,
      createdAt: material.createdAt,
      updatedAt: material.updatedAt,
    },
    parameters: parameter
      ? {
          id: parameter.id,
          category: parameter.category || '',
          package: parameter.package || '',
          resistance: parameter.resistance || '',
          capacitance: parameter.capacitance || '',
          tolerance: parameter.tolerance || '',
          voltage: parameter.voltage || '',
          power: parameter.power || '',
          inductance: parameter.inductance || '',
          frequency: parameter.frequency || '',
          temperature: parameter.temperature || '',
          extraParameters: asRecord(parameter.extraParameters),
        }
      : null,
    aliases: (aliases.docs as MaterialAlias[]).map((alias) => ({
      id: alias.id,
      aliasType: alias.aliasType || '',
      aliasValue: alias.aliasValue || '',
      vendorName: alias.vendorName || '',
      isPrimary: Boolean(alias.isPrimary),
    })),
    sourceJob: sourceJob
      ? { id: sourceJob.id, jobType: sourceJob.jobType, status: sourceJob.status, createdAt: sourceJob.createdAt }
      : null,
  }
}
