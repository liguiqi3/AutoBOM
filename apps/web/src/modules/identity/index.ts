// 身份与权限：本业务域的集合配置与领域服务。
// 别的业务域、页面、路由与 Worker 引用本域时一律从这里导入；模块内部文件之间才用相对路径

export { Roles } from './collections/Roles'
export { SSO_INTERNAL_SECRET_WRITE, SsoProviders } from './collections/SsoProviders'
export { SSO_LINKED_BY_VALUES, SsoIdentities } from './collections/SsoIdentities'
export { stampLogin, Users } from './collections/Users'
export { VerificationTokens } from './collections/VerificationTokens'
export {
  avatarFileIdOf,
  deleteAvatarFile,
  detectImageType,
  loadAvatarBuffer,
  loadSharp,
  storeAvatar,
  updateAvatarPointer,
  AVATAR_CANONICAL_SIZE,
  AVATAR_DEFAULT_SIZE,
  AVATAR_MAX_BYTES,
  AVATAR_SIZE_LIMIT_MESSAGE,
  AVATAR_SIZES,
  AVATAR_TYPE_MESSAGE,
  type AvatarSize,
} from './services/avatar'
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
export { normalizeProfileInput, PROFILE_FIELDS, PROFILE_LIMITS, updateOwnProfile, type ProfileField, type ProfileInput } from './services/profile'
export { setNotificationLocale } from './services/notificationLocale'
export {
  generatePublicId,
  isValidPublicId,
  PUBLIC_ID_ALPHABET,
  PUBLIC_ID_LENGTH,
  PUBLIC_ID_PATTERN,
  type PublicIdRandom,
} from './services/publicId'
export {
  hasOtherSignInMethods,
  linkSsoIdentityToUser,
  listPublicSsoProviders,
  listSsoIdentitiesForUser,
  resolveEnabledSsoProvider,
  unlinkSsoIdentity,
  type PublicSsoProvider,
  type SsoIdentityInfo,
  type SsoProviderRecord,
} from './services/sso'
export {
  collectSsoProviderProblems,
  normalizeSsoProvider,
  ssoSlugProblem,
  SSO_MAPPING_DEFAULTS,
  SSO_PROVIDER_KINDS,
  SSO_SIGNATURE_METHODS,
  SSO_SLUG_PATTERN,
  SSO_TOKEN_AUTH_METHODS,
  type NormalizedSsoProvider,
  type SsoProviderKind,
  type SsoProviderProblem,
  type SsoSignatureMethod,
  type SsoTokenAuthMethod,
} from './services/ssoProviderConfig'
export {
  completeOidcLogin,
  completeSsoLogin,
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
  type SsoLoginIdentity,
  type SsoLoginProviderOptions,
  type SecondFactorPath,
} from './services/security'
