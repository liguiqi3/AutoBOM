import type {
  CandidateEvidence,
  ConfidenceLevel,
  CoreCandidate,
  RowDiagnostics,
  UnmatchedReason,
} from './types'

// 候选依据、置信分级与未匹配原因分类（平台蓝图 3.5 / N4-02）。
// 所有函数均为纯函数，服务端与浏览器 UI 共用同一份元信息与分级口径。

export const CONFIDENCE_META: Record<ConfidenceLevel, { labelZh: string; labelEn: string; tone: 'ok' | 'warn' | 'danger' }> = {
  high: { labelZh: '高置信', labelEn: 'High confidence', tone: 'ok' },
  medium: { labelZh: '中置信', labelEn: 'Medium confidence', tone: 'warn' },
  low: { labelZh: '低置信', labelEn: 'Low confidence', tone: 'danger' },
}

export const UNMATCHED_REASON_META: Record<
  UnmatchedReason,
  { labelZh: string; labelEn: string; hintZh: string; hintEn: string }
> = {
  no_identifiable_fields: {
    labelZh: '缺少识别信息',
    labelEn: 'No identifiable fields',
    hintZh: '该行既无制造商 PN，也无有效描述或参数，请检查原始 BOM 或导入列映射。',
    hintEn: 'Row has neither a manufacturer PN nor usable parameters/description; check raw BOM or import profile.',
  },
  pn_not_in_library: {
    labelZh: '库中无此料号',
    labelEn: 'PN not in library',
    hintZh: '物料库及别名库未找到该制造商 PN，可手工绑定替代料或补录物料主档。',
    hintEn: 'Manufacturer PN was not found in materials or aliases; bind a substitute or add the part to the library.',
  },
  params_insufficient: {
    labelZh: '参数不足',
    labelEn: 'Insufficient parameters',
    hintZh: '该行无 PN，提取到的数值参数（阻值、容值、电感、电压、功率）一项都没有，或者参数总数少于匹配下限，可补充正则算子或手工绑定。',
    hintEn: 'No PN, and either no numeric parameter was extracted (resistance, capacitance, inductance, voltage, power) or fewer parameters than the matching minimum; add a regex operator or bind manually.',
  },
  filtered_by_lifecycle: {
    labelZh: '被生命周期过滤',
    labelEn: 'Filtered by lifecycle',
    hintZh: '曾召回候选料，但均被当前匹配方案的生命周期或有效物料策略排除。',
    hintEn: 'Candidates were found but excluded by the matching profile lifecycle or active-material filter.',
  },
  filtered_by_min_score: {
    labelZh: '低于最低得分',
    labelEn: 'Below minimum score',
    hintZh: '曾召回候选料，但得分均低于匹配方案设定的最低得分门槛。',
    hintEn: 'Candidates were found but scored below the matching profile minimum score threshold.',
  },
  strategy_disabled: {
    labelZh: '匹配策略已关闭',
    labelEn: 'Strategy disabled',
    hintZh: '该行可依赖的匹配策略在当前匹配方案中被禁用，可调整方案或手工绑定。',
    hintEn: 'Applicable matching strategies are disabled in the active matching profile.',
  },
  no_match_found: {
    labelZh: '库中无匹配规格',
    labelEn: 'No matching spec',
    hintZh: '按提取到的参数未在本地物料库查到匹配物料，可启用档位回退或加码。',
    hintEn: 'No material in the library matched the extracted parameters; enable gear fallback or add a new part.',
  },
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

// 置信分级口径（平台蓝图 3.5）：
// - high：真值历史确认、PN 精确/别名命中、模糊命中里写法不同但字符一样的（相似度 100%），或全关参精准匹配且 >= 90 分
// - medium：其余的 PN 模糊匹配（一边比另一边多出结尾的一段）、或参数精准匹配且 >= 75 分
// - low：档位回退、描述关键词回退、或其余低于 75 分候选
// 这里只看候选自己的分数；首选与别的规格不同的候选同分时再降一级，那一步在管线里（ties.ts）。
// 料号的模糊命中按它自己的相似度分（pnFuzzy），不看加分之后的分数：封装、规则、真值的后置加分会把相似度 90% 到 94% 的
// 模糊命中抬成「高置信」，而它是不是同一只料只取决于料号本身。多出结尾一段的最多是「中置信」，要人来确认
export const classifyConfidence = (candidate: Pick<CoreCandidate, 'matchSource' | 'score' | 'scoreBreakdown'>): ConfidenceLevel => {
  const bd = asRecord(candidate.scoreBreakdown)
  if (candidate.matchSource === 'truth') return 'high'
  if (candidate.matchSource === 'pn') {
    if (bd.pn !== undefined || bd.pnAlias !== undefined) return 'high'
    if (bd.pnFuzzy !== undefined) {
      const similarity = Number(bd.pnFuzzy)
      return similarity >= 100 ? 'high' : similarity >= 85 ? 'medium' : 'low'
    }
    return candidate.score >= 95 ? 'high' : candidate.score >= 85 ? 'medium' : 'low'
  }
  if (candidate.matchSource === 'precise') {
    const isFull = bd.legacyRule === '全关参绝对精准匹配'
    if (isFull && candidate.score >= 90) return 'high'
    return candidate.score >= 75 ? 'medium' : 'low'
  }
  if (candidate.matchSource === 'gear' || candidate.matchSource === 'rule') return 'low'
  return candidate.score >= 90 ? 'high' : candidate.score >= 75 ? 'medium' : 'low'
}

// 从候选的 matchSource 与 scoreBreakdown 生成结构化依据标签（供工作台直接渲染）
export const buildCandidateEvidence = (candidate: Pick<CoreCandidate, 'matchSource' | 'score' | 'scoreBreakdown'>): CandidateEvidence[] => {
  const bd = asRecord(candidate.scoreBreakdown)
  const items: CandidateEvidence[] = []

  if (candidate.matchSource === 'truth' || bd.truth !== undefined) {
    items.push({
      kind: 'truth',
      label: '真值表命中',
      detail: typeof bd.signature === 'string' ? bd.signature : undefined,
      scoreDelta: typeof bd.truth === 'number' ? bd.truth : undefined,
    })
  }
  if (bd.pn !== undefined) {
    items.push({ kind: 'pn_exact', label: 'PN 精确匹配', detail: typeof bd.matchedPN === 'string' ? bd.matchedPN : undefined, scoreDelta: Number(bd.pn) })
  } else if (bd.pnAlias !== undefined) {
    items.push({ kind: 'pn_alias', label: 'PN 别名命中', detail: typeof bd.matchedPN === 'string' ? bd.matchedPN : undefined, scoreDelta: Number(bd.pnAlias) })
  } else if (bd.pnFuzzy !== undefined) {
    items.push({
      kind: 'pn_fuzzy',
      label: `PN 模糊 ${bd.pnFuzzy}%`,
      detail: typeof bd.matchedPN === 'string' ? bd.matchedPN : undefined,
      scoreDelta: Number(bd.pnFuzzy),
    })
  }

  if (bd.parameterMatch !== undefined) {
    const matched = Number(bd.matchedParameters || 0)
    const effective = Number(bd.effectiveParameters || matched)
    items.push({
      kind: 'param_match',
      label: `关参一致 ${matched}/${effective}`,
      detail: typeof bd.legacyRule === 'string' ? bd.legacyRule : undefined,
      scoreDelta: Number(bd.parameterMatch),
    })
  }

  const gear = asRecord(bd.gear)
  if (gear.family) {
    const snapped = Array.isArray(gear.snapped) ? gear.snapped.join('/') : ''
    items.push({ kind: 'gear', label: '档位邻近回退', detail: snapped ? `${String(gear.original || '')} → ${snapped}` : undefined })
  }

  const descriptor = asRecord(bd.descriptor)
  if (descriptor.typeKeyword) {
    items.push({ kind: 'descriptor', label: `描述词 ${String(descriptor.typeKeyword)}`, detail: Array.isArray(descriptor.packageVariants) ? String(descriptor.packageVariants[0] || '') : undefined })
  }

  const pkg = asRecord(bd.packageMatch)
  if (pkg.material) {
    items.push({ kind: 'package', label: `封装 ${String(pkg.material)}`, scoreDelta: typeof pkg.bonus === 'number' ? pkg.bonus : undefined })
  }

  const ruleHit = asRecord(bd.ruleHit)
  if (ruleHit.rule) {
    items.push({ kind: 'classification', label: `规则 ${String(ruleHit.rule)}`, scoreDelta: typeof ruleHit.bonus === 'number' ? ruleHit.bonus : undefined })
  }

  if (bd.truthCategoryConfirmed === true) {
    items.push({ kind: 'truth', label: `真值确认 ${String(bd.truthCategory || '')}`, scoreDelta: typeof bd.truthCategoryBoost === 'number' ? bd.truthCategoryBoost : undefined })
  } else if (bd.truthCategoryConflict === true) {
    items.push({
      kind: 'truth',
      label: `真值类别冲突`,
      detail: typeof bd.truthCategory === 'string' ? bd.truthCategory : undefined,
      scoreDelta: typeof bd.truthCategoryDemotion === 'number' ? -bd.truthCategoryDemotion : undefined,
    })
  }

  const mfr = asRecord(bd.preferredManufacturer)
  if (mfr.manufacturer) {
    items.push({ kind: 'manufacturer', label: `优选 ${String(mfr.manufacturer)}`, scoreDelta: typeof mfr.bonus === 'number' ? mfr.bonus : undefined })
  }

  return items
}

// 精准归因未匹配原因（按因果优先级依次判断）
export const classifyUnmatchedReason = (diagnostics: RowDiagnostics): UnmatchedReason => {
  if (diagnostics.rawCandidateCount > 0) {
    if (diagnostics.droppedByMaterialFilter > 0 && diagnostics.droppedByMaterialFilter >= diagnostics.droppedByMinScore) {
      return 'filtered_by_lifecycle'
    }
    if (diagnostics.droppedByMinScore > 0) return 'filtered_by_min_score'
  }

  if (!diagnostics.hasPN && diagnostics.effectiveParamCount === 0 && !diagnostics.hasDescription) {
    return 'no_identifiable_fields'
  }

  const disabled = new Set(diagnostics.disabledStrategies)
  if (
    (diagnostics.hasPN && disabled.has('pn') && (diagnostics.effectiveParamCount < diagnostics.minParamRequired || disabled.has('parameter'))) ||
    (!diagnostics.hasPN && diagnostics.effectiveParamCount >= diagnostics.minParamRequired && disabled.has('parameter'))
  ) {
    return 'strategy_disabled'
  }

  if (diagnostics.hasPN) return 'pn_not_in_library'
  // 数值参数一项都没有：封装、公差对得再多也定不了规格，参数匹配不会给候选
  if (diagnostics.valueParamCount === 0) return 'params_insufficient'
  if (diagnostics.effectiveParamCount < diagnostics.minParamRequired) return 'params_insufficient'
  return 'no_match_found'
}
