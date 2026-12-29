import * as migration_20260915_171949 from './20260915_171949';
import * as migration_20260917_170036_add_truth_records_customer from './20260917_170036_add_truth_records_customer';
import * as migration_addUserRegexRules from './20261124_160209_add_user_regex_rules';
import * as migration_backfillImportJobParams from './20261125_013500_backfill_import_job_params';
import * as migration_rolesAsData from './20261127_040500_roles_as_data';
import * as migration_importJobRollback from './20261127_120000_import_job_rollback';
import * as migration_importJobRollbackData from './20261127_120100_import_job_rollback_data';
import * as migration_reviewQueue from './20261129_030000_review_queue';
import * as migration_reviewQueueData from './20261129_030100_review_queue_data';
import * as migration_notifications from './20261129_040000_notifications';
import * as migration_reviewReopen from './20261129_050000_review_reopen';
import * as migration_quotation from './20261130_090000_quotation';
import * as migration_quotationData from './20261130_090100_quotation_data';
import * as migration_payloadSecurityUpgrade from './20261201_090000_payload_security_upgrade';
import * as migration_rowComments from './20261201_150000_row_comments';
import * as migration_rowCommentsData from './20261201_150100_row_comments_data';
import * as migration_reviewApproval from './20261202_090000_review_approval';
import * as migration_reviewApprovalData from './20261202_090100_review_approval_data';
import * as migration_exportTemplates from './20261202_100000_export_templates';
import * as migration_importProfileSpec from './20261202_110000_import_profile_spec';
import * as migration_matchingProfiles from './20261202_120000_matching_profiles';
import * as migration_conversionProfiles from './20261202_130000_conversion_profiles';
import * as migration_projectsAndCustomerPrefs from './20261202_220000_projects_and_customer_prefs';
import * as migration_bomLifecycleAndDerivation from './20261203_100000_bom_lifecycle_and_derivation';
import * as migration_bomLifecycleData from './20261203_100100_bom_lifecycle_data';
import * as migration_systemSettings from './20261203_140000_system_settings';
import * as migration_jobOutbox from './20261203_160000_job_outbox';
import * as migration_materialGovernance from './20261203_180000_material_governance';
import * as migration_deliveryAndReports from './20261203_200000_delivery_and_reports';
import * as migration_apiKeysAndWebhooks from './20261203_220000_api_keys_and_webhooks';
import * as migration_security2faOidc from './20261203_230000_security_2fa_oidc';
import * as migration_enterpriseIntegrations from './20261204_090000_enterprise_integrations';
import * as migration_webhookIntegrationEvents from './20261204_110000_webhook_integration_events';
import * as migration_autoSyncOnComplete from './20261204_130000_auto_sync_on_complete';
import * as migration_apiUsage from './20261205_090000_api_usage';
import * as migration_apiUsageAlerts from './20261206_030000_api_usage_alerts';
import * as migration_dataMaintenance from './20261206_060000_data_maintenance';
import * as migration_priceDataImport from './20261206_070000_price_data_import';
import * as migration_quotationExportLocale from './20261208_090000_quotation_export_locale';
import * as migration_scheduledReportLocale from './20261208_213000_scheduled_report_locale';
import * as migration_materialParameterPackageKey from './20261210_030000_material_parameter_package_key';
import * as migration_scheduledReportLocaleEnum from './20261210_040000_scheduled_report_locale_enum';
import * as migration_ruleSimulations from './20261210_100000_rule_simulations';
import * as migration_ruleSimulationTruthRows from './20261210_110000_rule_simulation_truth_rows';
import * as migration_requestErrors from './20261211_010000_request_errors';
import * as migration_changeRequestPrevious from './20261211_020000_material_change_request_previous';
import * as migration_usersNotificationLocale from './20261212_100000_users_notification_locale';
import * as migration_quotationExportFormat from './20261212_230000_quotation_export_format';
import * as migration_quotationRevisions from './20261213_010000_quotation_revisions';
import * as migration_bomSubBom from './20261213_020000_bom_sub_bom_and_quotation_levels';
import * as migration_compareSessions from './20261217_010000_compare_sessions_and_decisions';
import * as migration_apiKeyReviewsScope from './20261218_010000_api_key_reviews_scope';
import * as migration_materialLegacyCode from './20261219_010000_material_legacy_code';
import * as migration_materialUsage from './20261220_010000_material_usage';
import * as migration_solderApiScopes from './20261222_010200_solder_api_scopes';
import * as migration_apiKeyFilesScope from './20261222_010300_api_key_files_scope';
import * as migration_addTrgmIndexes from './add-trgm-indexes';
import * as migration_sanitizeAuditSecrets from './sanitize-audit-secrets';
import * as migration_materialCostFields from './20261221_010000_material_cost_fields';
import * as migration_processingFeeLibrary from './20261221_010100_processing_fee_library';
import * as migration_processingFeePermissionsData from './20261221_010200_processing_fee_permissions_data';
import * as migration_solderBoards from './20261222_010000_solder_boards';
import * as migration_solderRolesData from './20261222_010100_solder_roles_data';
import * as migration_ssoProvidersAndIdentities from './20261225_010000_sso_providers_and_identities';
import * as migration_ssoPermissionEnum from './20261225_010100_sso_permission_enum';
import * as migration_ssoPermissionData from './20261225_010200_sso_permission_data';
import * as migration_userProfile from './20261225_010300_user_profile';
import * as migration_userProfilePublicIdBackfill from './20261225_010400_user_profile_public_id_backfill';
import * as migration_materialFavorites from './20261225_010500_material_favorites';
import * as migration_registrationTerms from './20261225_010600_registration_terms';
import * as migration_materialLibraries from './20261226_010000_material_libraries';
import * as migration_librariesOwnPermissionEnum from './20261226_010100_libraries_own_permission_enum';
import * as migration_librariesOwnRoles from './20261226_010200_libraries_own_roles';
import * as migration_apiKeyLibraryCustomerScopes from './20261227_010000_api_key_library_customer_scopes';
import * as migration_libraryMembersAndRevisions from './20261228_010000_library_members_and_revisions'
import * as migration_customerImport from './20261229_010000_customer_import';
import * as migration_systemMetricsDaily from './20261230_010000_system_metrics_daily';

// 注意：payload.config.ts 只给适配器传了 migrationDir、没有传 migrations 数组，
// 所以 `payload migrate` 并不读取本文件，而是按 migrationDir 下文件名的字母序自动发现并执行迁移
// （2026-11-25 在空库上实测：日期前缀的迁移排在 add-trgm-indexes 与 sanitize-audit-secrets 之前）。
// 下面的列表按这个真实顺序排列，只是给人看的清单；新增迁移时同步登记，并确认它不依赖排在后面的迁移。
// 另外 `payload migrate:create` 会重写本文件——带连字符的文件名会变成非法变量名，需手工修正
export const migrations = [
  {
    up: migration_20260915_171949.up,
    down: migration_20260915_171949.down,
    name: '20260915_171949',
  },
  {
    up: migration_20260917_170036_add_truth_records_customer.up,
    down: migration_20260917_170036_add_truth_records_customer.down,
    name: '20260917_170036_add_truth_records_customer',
  },
  {
    up: migration_addUserRegexRules.up,
    down: migration_addUserRegexRules.down,
    name: '20261124_160209_add_user_regex_rules',
  },
  {
    up: migration_backfillImportJobParams.up,
    down: migration_backfillImportJobParams.down,
    name: '20261125_013500_backfill_import_job_params',
  },
  {
    up: migration_rolesAsData.up,
    down: migration_rolesAsData.down,
    name: '20261127_040500_roles_as_data',
  },
  {
    up: migration_importJobRollback.up,
    down: migration_importJobRollback.down,
    name: '20261127_120000_import_job_rollback',
  },
  {
    up: migration_importJobRollbackData.up,
    down: migration_importJobRollbackData.down,
    name: '20261127_120100_import_job_rollback_data',
  },
  {
    up: migration_reviewQueue.up,
    down: migration_reviewQueue.down,
    name: '20261129_030000_review_queue',
  },
  {
    up: migration_reviewQueueData.up,
    down: migration_reviewQueueData.down,
    name: '20261129_030100_review_queue_data',
  },
  {
    up: migration_notifications.up,
    down: migration_notifications.down,
    name: '20261129_040000_notifications',
  },
  {
    up: migration_reviewReopen.up,
    down: migration_reviewReopen.down,
    name: '20261129_050000_review_reopen',
  },
  {
    up: migration_quotation.up,
    down: migration_quotation.down,
    name: '20261130_090000_quotation',
  },
  {
    up: migration_quotationData.up,
    down: migration_quotationData.down,
    name: '20261130_090100_quotation_data',
  },
  {
    up: migration_payloadSecurityUpgrade.up,
    down: migration_payloadSecurityUpgrade.down,
    name: '20261201_090000_payload_security_upgrade',
  },
  {
    up: migration_rowComments.up,
    down: migration_rowComments.down,
    name: '20261201_150000_row_comments',
  },
  {
    up: migration_rowCommentsData.up,
    down: migration_rowCommentsData.down,
    name: '20261201_150100_row_comments_data',
  },
  {
    up: migration_reviewApproval.up,
    down: migration_reviewApproval.down,
    name: '20261202_090000_review_approval',
  },
  {
    up: migration_reviewApprovalData.up,
    down: migration_reviewApprovalData.down,
    name: '20261202_090100_review_approval_data',
  },
  {
    up: migration_exportTemplates.up,
    down: migration_exportTemplates.down,
    name: '20261202_100000_export_templates',
  },
  {
    up: migration_importProfileSpec.up,
    down: migration_importProfileSpec.down,
    name: '20261202_110000_import_profile_spec',
  },
  {
    up: migration_matchingProfiles.up,
    down: migration_matchingProfiles.down,
    name: '20261202_120000_matching_profiles',
  },
  {
    up: migration_conversionProfiles.up,
    down: migration_conversionProfiles.down,
    name: '20261202_130000_conversion_profiles',
  },
  {
    up: migration_projectsAndCustomerPrefs.up,
    down: migration_projectsAndCustomerPrefs.down,
    name: '20261202_220000_projects_and_customer_prefs',
  },
  {
    up: migration_bomLifecycleAndDerivation.up,
    down: migration_bomLifecycleAndDerivation.down,
    name: '20261203_100000_bom_lifecycle_and_derivation',
  },
  {
    up: migration_bomLifecycleData.up,
    down: migration_bomLifecycleData.down,
    name: '20261203_100100_bom_lifecycle_data',
  },
  {
    up: migration_systemSettings.up,
    down: migration_systemSettings.down,
    name: '20261203_140000_system_settings',
  },
  {
    up: migration_jobOutbox.up,
    down: migration_jobOutbox.down,
    name: '20261203_160000_job_outbox',
  },
  {
    up: migration_materialGovernance.up,
    down: migration_materialGovernance.down,
    name: '20261203_180000_material_governance',
  },
  {
    up: migration_deliveryAndReports.up,
    down: migration_deliveryAndReports.down,
    name: '20261203_200000_delivery_and_reports',
  },
  {
    up: migration_apiKeysAndWebhooks.up,
    down: migration_apiKeysAndWebhooks.down,
    name: '20261203_220000_api_keys_and_webhooks',
  },
  {
    up: migration_security2faOidc.up,
    down: migration_security2faOidc.down,
    name: '20261203_230000_security_2fa_oidc',
  },
  {
    up: migration_enterpriseIntegrations.up,
    down: migration_enterpriseIntegrations.down,
    name: '20261204_090000_enterprise_integrations',
  },
  {
    up: migration_webhookIntegrationEvents.up,
    down: migration_webhookIntegrationEvents.down,
    name: '20261204_110000_webhook_integration_events',
  },
  {
    up: migration_autoSyncOnComplete.up,
    down: migration_autoSyncOnComplete.down,
    name: '20261204_130000_auto_sync_on_complete',
  },
  {
    up: migration_apiUsage.up,
    down: migration_apiUsage.down,
    name: '20261205_090000_api_usage',
  },
  {
    up: migration_apiUsageAlerts.up,
    down: migration_apiUsageAlerts.down,
    name: '20261206_030000_api_usage_alerts',
  },
  {
    up: migration_addTrgmIndexes.up,
    down: migration_addTrgmIndexes.down,
    name: 'add-trgm-indexes',
  },
  {
    up: migration_sanitizeAuditSecrets.up,
    down: migration_sanitizeAuditSecrets.down,
    name: 'sanitize-audit-secrets',
  },
  {
    up: migration_dataMaintenance.up,
    down: migration_dataMaintenance.down,
    name: '20261206_060000_data_maintenance',
  },
  {
    up: migration_priceDataImport.up,
    down: migration_priceDataImport.down,
    name: '20261206_070000_price_data_import',
  },
  {
    up: migration_quotationExportLocale.up,
    down: migration_quotationExportLocale.down,
    name: '20261208_090000_quotation_export_locale',
  },
  {
    up: migration_scheduledReportLocale.up,
    down: migration_scheduledReportLocale.down,
    name: '20261208_213000_scheduled_report_locale',
  },
  {
    up: migration_materialParameterPackageKey.up,
    down: migration_materialParameterPackageKey.down,
    name: '20261210_030000_material_parameter_package_key',
  },
  {
    up: migration_scheduledReportLocaleEnum.up,
    down: migration_scheduledReportLocaleEnum.down,
    name: '20261210_040000_scheduled_report_locale_enum',
  },
  {
    up: migration_ruleSimulations.up,
    down: migration_ruleSimulations.down,
    name: '20261210_100000_rule_simulations',
  },
  {
    up: migration_ruleSimulationTruthRows.up,
    down: migration_ruleSimulationTruthRows.down,
    name: '20261210_110000_rule_simulation_truth_rows',
  },
  {
    up: migration_requestErrors.up,
    down: migration_requestErrors.down,
    name: '20261211_010000_request_errors',
  },
  {
    up: migration_changeRequestPrevious.up,
    down: migration_changeRequestPrevious.down,
    name: '20261211_020000_material_change_request_previous',
  },
  {
    up: migration_usersNotificationLocale.up,
    down: migration_usersNotificationLocale.down,
    name: '20261212_100000_users_notification_locale',
  },
  {
    up: migration_quotationExportFormat.up,
    down: migration_quotationExportFormat.down,
    name: '20261212_230000_quotation_export_format',
  },
  {
    up: migration_quotationRevisions.up,
    down: migration_quotationRevisions.down,
    name: '20261213_010000_quotation_revisions',
  },
  {
    up: migration_bomSubBom.up,
    down: migration_bomSubBom.down,
    name: '20261213_020000_bom_sub_bom_and_quotation_levels',
  },
  {
    up: migration_compareSessions.up,
    down: migration_compareSessions.down,
    name: '20261217_010000_compare_sessions_and_decisions',
  },
  {
    up: migration_apiKeyReviewsScope.up,
    down: migration_apiKeyReviewsScope.down,
    name: '20261218_010000_api_key_reviews_scope',
  },
  {
    up: migration_materialLegacyCode.up,
    down: migration_materialLegacyCode.down,
    name: '20261219_010000_material_legacy_code',
  },
  {
    up: migration_materialUsage.up,
    down: migration_materialUsage.down,
    name: '20261220_010000_material_usage',
  },
  {
    up: migration_materialCostFields.up,
    down: migration_materialCostFields.down,
    name: '20261221_010000_material_cost_fields',
  },
  {
    up: migration_processingFeeLibrary.up,
    down: migration_processingFeeLibrary.down,
    name: '20261221_010100_processing_fee_library',
  },
  {
    up: migration_processingFeePermissionsData.up,
    down: migration_processingFeePermissionsData.down,
    name: '20261221_010200_processing_fee_permissions_data',
  },
  {
    up: migration_solderBoards.up,
    down: migration_solderBoards.down,
    name: '20261222_010000_solder_boards',
  },
  {
    up: migration_solderRolesData.up,
    down: migration_solderRolesData.down,
    name: '20261222_010100_solder_roles_data',
  },
  {
    up: migration_solderApiScopes.up,
    down: migration_solderApiScopes.down,
    name: '20261222_010200_solder_api_scopes',
  },
  {
    up: migration_apiKeyFilesScope.up,
    down: migration_apiKeyFilesScope.down,
    name: '20261222_010300_api_key_files_scope',
  },
  {
    up: migration_ssoProvidersAndIdentities.up,
    down: migration_ssoProvidersAndIdentities.down,
    name: '20261225_010000_sso_providers_and_identities',
  },
  {
    up: migration_ssoPermissionEnum.up,
    down: migration_ssoPermissionEnum.down,
    name: '20261225_010100_sso_permission_enum',
  },
  {
    up: migration_ssoPermissionData.up,
    down: migration_ssoPermissionData.down,
    name: '20261225_010200_sso_permission_data',
  },
  {
    up: migration_userProfile.up,
    down: migration_userProfile.down,
    name: '20261225_010300_user_profile',
  },
  {
    up: migration_userProfilePublicIdBackfill.up,
    down: migration_userProfilePublicIdBackfill.down,
    name: '20261225_010400_user_profile_public_id_backfill',
  },
  {
    up: migration_materialFavorites.up,
    down: migration_materialFavorites.down,
    name: '20261225_010500_material_favorites',
  },
  {
    up: migration_registrationTerms.up,
    down: migration_registrationTerms.down,
    name: '20261225_010600_registration_terms',
  },
  // 物料库（清单第 205 节）：物料主数据按库归属
  {
    up: migration_materialLibraries.up,
    down: migration_materialLibraries.down,
    name: '20261226_010000_material_libraries',
  },
  {
    up: migration_librariesOwnPermissionEnum.up,
    down: migration_librariesOwnPermissionEnum.down,
    name: '20261226_010100_libraries_own_permission_enum',
  },
  {
    up: migration_librariesOwnRoles.up,
    down: migration_librariesOwnRoles.down,
    name: '20261226_010200_libraries_own_roles',
  },
  // 物料库与客户列表的开放接口（清单第 206 节）：API 密钥作用域加三个值
  {
    up: migration_apiKeyLibraryCustomerScopes.up,
    down: migration_apiKeyLibraryCustomerScopes.down,
    name: '20261227_010000_api_key_library_customer_scopes',
  },
  // 物料库的成员与修订历史（清单第 207 节）
  {
    up: migration_libraryMembersAndRevisions.up,
    down: migration_libraryMembersAndRevisions.down,
    name: '20261228_010000_library_members_and_revisions',
  },
  // 客户列表导入（清单第 208 节）：客户导入暂存表、任务类型与文件来源类型加一个值
  {
    up: migration_customerImport.up,
    down: migration_customerImport.down,
    name: '20261229_010000_customer_import',
  },
  // 容量与会话趋势（v2.39.0）：每日容量快照表 + 系统设置的告警阈值两列
  {
    up: migration_systemMetricsDaily.up,
    down: migration_systemMetricsDaily.down,
    name: '20261230_010000_system_metrics_daily',
  },
];
