// 匹配：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径

export { MatchingCandidates } from './collections/MatchingCandidates'
export { MatchingProfiles } from './collections/MatchingProfiles'
export { MatchingRuns } from './collections/MatchingRuns'

export * from './services/gearTable'
export * from './services/matchingPolicy'
export * from './services/matchingLabels'
export * from './services/matchingProfiles'
export * from './services/matchingTrial'
export * from './services/parameterPatterns'
export * from './services/ruleSimulation'
export * from './services/benchmarkBaseline'
export * from './services/ruleVersionGuard'
export * from './services/runMatching'
export * from './services/runs/detail'
export * from './services/runs/removal'
export * from './services/simpleMatcher'
export * from './services/truthCheck'
export * from './services/truthCheckReport'
