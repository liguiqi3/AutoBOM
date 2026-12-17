// 身份与权限：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径

export { Roles } from './collections/Roles'
export { stampLogin, Users } from './collections/Users'
export { VerificationTokens } from './collections/VerificationTokens'
export { BUILT_IN_ROLES, type BuiltinRoleDefinition } from './services/builtInRoles'
export { accountSnapshot, ensureBuiltInRoles, resolveRole, roleIdByCode, type ResolvedRole } from './services/roleResolution'
export { guardRoleAssignment, guardSuperAdminDelete, protectRole, protectRoleFromDelete } from './services/roleGuards'
export {
  burnPasswordHashWork,
  clearLoginLock,
  noteUnknownIdentifierFailure,
  UNKNOWN_IDENTIFIER_FAILURE_TTL_SEC,
  unknownIdentifierLock,
  type LoginLockState,
} from './services/loginEnumerationGuard'
export { LOGIN_TURN_TTL_MS, LOGIN_TURN_WAIT_MS, withLoginTurn } from './services/loginTurn'
export { setNotificationLocale } from './services/notificationLocale'
export {
  completeOidcLogin,
  disableTotpForUser,
  enableTotpForUser,
  forceLogoutAllSessions,
  issueSessionForUser,
  listActiveSessions,
  LOGIN_ROUTE_CONTEXT,
  loginRouteContext,
  revokeSingleSession,
  SECOND_FACTOR_MAX_ATTEMPTS,
  SECOND_FACTOR_WINDOW_SEC,
  setupTotpForUser,
  verifyLoginSecondFactor,
  verifyUserSecondFactor,
  type ActiveSessionInfo,
  type LoginSecondFactorOutcome,
  type SecondFactorPath,
} from './services/security'
