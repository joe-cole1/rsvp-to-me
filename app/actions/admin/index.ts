// The administrator server actions, split by domain like app/actions/event.
// Deliberately NOT a "use server" file, and ./session is not re-exported: that
// helper must stay un-invocable.
export {
  getAdminUsers,
  updateUserRole,
  deleteUserAccount,
  cancelAccountDeletion,
  deleteUserAccountImmediately,
  createAdminUser,
} from "./users";
export { getAdminStats, getAdminEvents, deleteEventAdmin } from "./events";
export { getInviteCodes, createInviteCode, revokeInviteCode } from "./invites";
export { getSystemConfig, updateSystemConfig } from "./config";
export {
  testEmailConfigAction,
  getEmailDiagnosticsAction,
  getDeliveryDiagnosticsAction,
  checkAppriseHealthAction,
  previewTelegramBotAction,
  saveTelegramBotAction,
  testTelegramConfigAction,
  verifySavedSmtpAction,
} from "./delivery";
export {
  getEmailTemplatesAdmin,
  saveEmailTemplateAction,
  resetEmailTemplateAction,
  resetAllEmailTemplatesAction,
  previewEmailTemplateAction,
  sendEmailTemplateTestAction,
} from "./emailTemplates";
export {
  createBackupAction,
  listBackupsAction,
  deleteBackupAction,
  getBackupConfig,
  updateBackupConfigAction,
} from "./backups";
export {
  getThemePresets,
  createThemePreset,
  saveThemePresetDefault,
  updateThemePreset,
  deleteThemePreset,
  getPresetIconSummaries,
} from "./themePresets";
