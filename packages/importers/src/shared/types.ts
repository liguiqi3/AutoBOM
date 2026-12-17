export type ImportIssue = {
  rowNo?: number
  field?: string
  message: string
}

export type ProbeResult = {
  matched: boolean
  reason?: string
}

export type ParsedRecord = {
  rowNo: number
  raw: Record<string, unknown>
}

export type NormalizedRecord<T = Record<string, unknown>> = ParsedRecord & {
  normalized: T
  dedupeKey: string
  validationErrors: ImportIssue[]
}

export type ImportSummary = {
  total: number
  valid: number
  invalid: number
  skipped: number
  issues: ImportIssue[]
}

export type BomNormalizedRow = {
  customerPartNumber?: string
  manufacturerPN?: string
  manufacturerPNs?: string[]
  manufacturer?: string
  supplier?: string
  description?: string
  refdes?: string
  qty?: number
  packageRaw?: string
  layer?: string
  customerGrade?: string
  normalizedData: Record<string, unknown>
}

export type MaterialNormalizedRow = {
  materialCode: string
  normalizedName: string
  category?: string
  manufacturer?: string
  manufacturerPN?: string
  defaultPackage?: string
  lifecycleStatus?: string
  rawParameters: Record<string, unknown>
}

export type TruthNormalizedRow = {
  inputSignature: string
  category?: string
  package?: string
  expectedParams: Record<string, unknown>
  notes?: string
  // 「期望物料」一列写的原文（物料编码或制造商 PN）；没有这一列或这一格是空的不带
  expectedMaterialText?: string
  // 换好的物料（物料库里的物料 ID）：导入器不查库，由应用的导入服务填；原文对不上物料库的行带着校验错误，不会走到写入
  expectedMaterial?: string
}
