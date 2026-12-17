// 物料主数据治理纯函数核心（N7-01 / N7-02）：
//   1. 类目树成环检测与祖先参数模板继承合并
//   2. 物料完整度 0–100 评分与缺失字段/类型异常清单
//   3. 重复物料归一化匹配键
// 位于 @autobom/core，零框架/数据库依赖，可供后台、接口、前端与测试共同复用

export type CategoryParamDataType = 'string' | 'number' | 'enum' | 'boolean'

export type CategoryParamSpec = {
  key: string
  label: string
  dataType: CategoryParamDataType
  unit?: string
  required?: boolean
  enumValues?: string[]
}

export type CategoryTreeNodeInput = {
  id: string
  code: string
  name: string
  parentId: string | null
  parameterTemplate?: CategoryParamSpec[]
  sortOrder?: number
}

export type QualityIssueSeverity = 'critical' | 'recommended'
export type QualityIssueKind = 'core' | 'parameter' | 'type_mismatch'

export type MaterialQualityIssue = {
  field: string
  label: string
  severity: QualityIssueSeverity
  kind: QualityIssueKind
  detail?: string
  // 同一个 field 下的不同缺项（标准化参数是「少于 2 项」还是「一项都没有」）：界面按它换成当前语言的叫法
  code?: 'params_few' | 'params_none'
}

export type MaterialQualityGrade = 'A' | 'B' | 'C' | 'D'

export type MaterialQualityResult = {
  score: number
  grade: MaterialQualityGrade
  missingFields: MaterialQualityIssue[]
  matchedParams: number
  requiredParams: number
}

export type MaterialQualitySubject = {
  materialCode?: string | null
  normalizedName?: string | null
  category?: string | null
  manufacturer?: string | null
  manufacturerPN?: string | null
  defaultPackage?: string | null
  lifecycleStatus?: string | null
}

export type MaterialParamEntry = {
  paramName: string
  paramValueText?: string | null
  paramValueNum?: number | null
  unit?: string | null
}

// 清洗并校验参数模板列表：去除空键、同键后者覆盖前者
export const normalizeCategoryTemplate = (raw: unknown): CategoryParamSpec[] => {
  if (!Array.isArray(raw)) return []
  const byKey = new Map<string, CategoryParamSpec>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const key = typeof rec.key === 'string' ? rec.key.trim() : ''
    if (!key) continue
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : key
    const rawType = typeof rec.dataType === 'string' ? rec.dataType : 'string'
    const dataType: CategoryParamDataType =
      rawType === 'number' || rawType === 'enum' || rawType === 'boolean' ? rawType : 'string'
    const unit = typeof rec.unit === 'string' && rec.unit.trim() ? rec.unit.trim() : undefined
    const required = Boolean(rec.required)
    const enumValues = Array.isArray(rec.enumValues)
      ? rec.enumValues.map((v) => String(v).trim()).filter(Boolean)
      : undefined
    byKey.set(key, { key, label, dataType, unit, required, ...(enumValues && enumValues.length > 0 ? { enumValues } : {}) })
  }
  return [...byKey.values()]
}

// 检测将 nodeId 的父级设为 candidateParentId 是否会形成环（含自环）
export const detectCategoryCycle = (
  nodes: ReadonlyArray<{ id: string; parentId: string | null }>,
  nodeId: string,
  candidateParentId: string | null | undefined,
): boolean => {
  if (!candidateParentId) return false
  if (candidateParentId === nodeId) return true
  const parentOf = new Map<string, string | null>()
  for (const n of nodes) parentOf.set(n.id, n.parentId)

  const visited = new Set<string>([nodeId])
  let cursor: string | null | undefined = candidateParentId
  while (cursor) {
    if (visited.has(cursor)) return true
    visited.add(cursor)
    cursor = parentOf.get(cursor)
  }
  return false
}

// 沿类目树自根向叶合并参数模板（子类目同名 key 覆盖父类目）
export const mergeCategoryTemplates = (
  nodes: ReadonlyArray<CategoryTreeNodeInput>,
  targetCategoryId: string,
): CategoryParamSpec[] => {
  const byId = new Map<string, CategoryTreeNodeInput>()
  for (const node of nodes) byId.set(node.id, node)

  const chain: CategoryTreeNodeInput[] = []
  const seen = new Set<string>()
  let cursor: string | null = targetCategoryId
  while (cursor && !seen.has(cursor)) {
    const node = byId.get(cursor)
    if (!node) break
    seen.add(cursor)
    chain.push(node)
    cursor = node.parentId
  }
  chain.reverse()

  const merged = new Map<string, CategoryParamSpec>()
  for (const node of chain) {
    for (const spec of normalizeCategoryTemplate(node.parameterTemplate)) {
      merged.set(spec.key, spec)
    }
  }
  return [...merged.values()]
}

const isParamValueCompatible = (spec: CategoryParamSpec, param: MaterialParamEntry): boolean => {
  const text = (param.paramValueText ?? '').trim()
  const hasNum = typeof param.paramValueNum === 'number' && Number.isFinite(param.paramValueNum)
  if (!text && !hasNum) return false

  switch (spec.dataType) {
    case 'number':
      if (hasNum) return true
      return /^[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/.test(text)
    case 'boolean':
      return /^(true|false|yes|no|1|0|是|否)$/i.test(text)
    case 'enum':
      if (!spec.enumValues || spec.enumValues.length === 0) return Boolean(text || hasNum)
      return spec.enumValues.some((v) => v.toLowerCase() === text.toLowerCase())
    case 'string':
    default:
      return Boolean(text || hasNum)
  }
}

const gradeOf = (score: number): MaterialQualityGrade => {
  if (score >= 90) return 'A'
  if (score >= 75) return 'B'
  if (score >= 55) return 'C'
  return 'D'
}

// 评估单条物料的数据完整度（0–100）：
//   核心主数据 60 分：物料编码(10)、标准名称(10)、分类(10)、制造厂商(10)、制造商 PN(10)、默认封装(5)、已知生命周期(5)
//   参数完整度 40 分：命中类目模板时按模板必填项逐项核对存在性与类型；无模板时按标准化参数条数计分（≥2 条满分，1 条 25 分）
export const evaluateMaterialQuality = (
  material: MaterialQualitySubject,
  parameters: ReadonlyArray<MaterialParamEntry> = [],
  templateSpecs: ReadonlyArray<CategoryParamSpec> = [],
): MaterialQualityResult => {
  let score = 0
  const missingFields: MaterialQualityIssue[] = []

  const coreChecks: Array<{
    field: string
    label: string
    weight: number
    severity: QualityIssueSeverity
    ok: boolean
  }> = [
    { field: 'materialCode', label: '物料编码', weight: 10, severity: 'critical', ok: Boolean(material.materialCode?.trim()) },
    { field: 'normalizedName', label: '标准名称', weight: 10, severity: 'critical', ok: Boolean(material.normalizedName?.trim()) },
    { field: 'category', label: '分类', weight: 10, severity: 'critical', ok: Boolean(material.category?.trim()) },
    { field: 'manufacturer', label: '制造厂商', weight: 10, severity: 'critical', ok: Boolean(material.manufacturer?.trim()) },
    { field: 'manufacturerPN', label: '制造商 PN', weight: 10, severity: 'critical', ok: Boolean(material.manufacturerPN?.trim()) },
    { field: 'defaultPackage', label: '默认封装', weight: 5, severity: 'recommended', ok: Boolean(material.defaultPackage?.trim()) },
    {
      field: 'lifecycleStatus',
      label: '生命周期',
      weight: 5,
      severity: 'recommended',
      ok: Boolean(material.lifecycleStatus && material.lifecycleStatus !== 'unknown'),
    },
  ]

  for (const check of coreChecks) {
    if (check.ok) score += check.weight
    else missingFields.push({ field: check.field, label: check.label, severity: check.severity, kind: 'core' })
  }

  const paramMap = new Map<string, MaterialParamEntry>()
  for (const p of parameters) {
    const key = p.paramName.trim().toLowerCase()
    if (key) paramMap.set(key, p)
  }

  const requiredSpecs = templateSpecs.filter((s) => s.required)
  const effectiveSpecs = requiredSpecs.length > 0 ? requiredSpecs : templateSpecs
  let matchedParams = 0

  if (effectiveSpecs.length > 0) {
    for (const spec of effectiveSpecs) {
      const found = paramMap.get(spec.key.trim().toLowerCase()) || paramMap.get(spec.label.trim().toLowerCase())
      if (!found) {
        missingFields.push({
          field: `param:${spec.key}`,
          label: spec.unit ? `${spec.label} (${spec.unit})` : spec.label,
          severity: spec.required ? 'critical' : 'recommended',
          kind: 'parameter',
        })
      } else if (!isParamValueCompatible(spec, found)) {
        missingFields.push({
          field: `param:${spec.key}`,
          label: spec.label,
          severity: 'recommended',
          kind: 'type_mismatch',
          detail: `期望类型 ${spec.dataType}`,
        })
      } else {
        matchedParams += 1
      }
    }
    score += Math.round((matchedParams / effectiveSpecs.length) * 40)
  } else {
    const validParams = parameters.filter(
      (p) => Boolean(p.paramValueText?.trim()) || (typeof p.paramValueNum === 'number' && Number.isFinite(p.paramValueNum)),
    ).length
    matchedParams = validParams
    if (validParams >= 2) score += 40
    else if (validParams === 1) {
      score += 25
      missingFields.push({
        field: 'parameters',
        label: '关键性能参数（少于 2 项）',
        severity: 'recommended',
        kind: 'parameter',
        code: 'params_few',
      })
    } else {
      missingFields.push({ field: 'parameters', label: '标准化参数', severity: 'recommended', kind: 'parameter', code: 'params_none' })
    }
  }

  const bounded = Math.max(0, Math.min(100, score))
  return {
    score: bounded,
    grade: gradeOf(bounded),
    missingFields,
    matchedParams,
    requiredParams: effectiveSpecs.length,
  }
}

// 重复物料检测归一化键：去首尾空白、转大写、折叠空白与连字符
export const normalizeDuplicateKey = (value: string | null | undefined): string => {
  if (!value) return ''
  return value
    .trim()
    .toUpperCase()
    .replace(/[\s\-_/]+/g, '')
}
