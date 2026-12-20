export type EmailProviderSelection =
  "smtp" | "cloudflare_api" | "apprise" | "console" | "retired" | "invalid" | "none";

export type SmsProviderSelection = "apprise" | "retired" | "invalid" | "none";

export type ProviderResolutionSource = "database" | "environment" | "default" | "none";

export interface EffectiveEmailProvider {
  provider: EmailProviderSelection;
  source: ProviderResolutionSource;
  retiredSelected: boolean;
  legacyImplicit: boolean;
}

export interface EffectiveSmsProvider {
  provider: SmsProviderSelection;
  source: ProviderResolutionSource;
  retiredSelected: boolean;
  legacyImplicit: boolean;
}

export type LegacyRemediationState =
  "clean" | "retired_selected" | "replacement_missing" | "replacement_ready" | "env_only";

export interface LegacyChannelStatus {
  channel: "email" | "sms";
  hasLegacyDb: boolean;
  legacyDbKeys: string[];
  hasLegacyEnv: boolean;
  legacyEnvVars: string[];
  retiredSelectorActive: boolean;
  legacyImplicit: boolean;
  effectiveProvider: string;
  providerSource: ProviderResolutionSource;
  replacementReady: boolean;
  state: LegacyRemediationState;
}

export interface LegacyTransportStatus {
  email: LegacyChannelStatus;
  sms: LegacyChannelStatus;
}

export interface PolicyOptions {
  allowConsole?: boolean;
  hasPhase4Schema?: boolean;
  hasPhase5Methods?: boolean;
  mode?: "runtime" | "readiness";
  decodeStrict?: (value: string) => string;
}

export const LEGACY_EMAIL_DB_KEYS: readonly string[];
export const LEGACY_EMAIL_ENV_VARS: readonly string[];
export const LEGACY_SMS_DB_KEYS: readonly string[];
export const LEGACY_SMS_ENV_VARS: readonly string[];
export const SURVIVING_EMAIL_PROVIDERS: readonly ("smtp" | "cloudflare_api" | "apprise")[];
export const SURVIVING_SMS_PROVIDERS: readonly ["apprise"];
export const CONFIG_SECRET_KEYS: readonly string[];

export function isPublicAddress(address: string): boolean;
export function getConfigEncryptionSecret(
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): string;
export function decryptConfigStrictValue(encryptedData: string, secret: string): string;
export function decodePreConversionSecret(
  value: string,
  secret: string,
  encryptionMarker?: string
): string;
export function buildSecretDecoder(
  map: Record<string, string>,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
  mode?: "runtime" | "readiness"
): (value: string) => string;
export function cloudflareApiSendUrl(accountId: string | undefined): string | null;
export function isAllowedPlaintextAppriseHost(
  hostname: string,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): boolean;
export function validateAppriseApiUrl(
  rawUrl: string,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): { ok: true; url: string } | { ok: false; reason: "invalid_url" | "insecure_url" };
export function encodeAppriseBasicAuth(
  rawAuth: string
): { ok: true; header: string } | { ok: false; reason: "invalid_auth" };
export function resolveAppriseConfigSync(
  map: Record<string, string>,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
  decodeStrict?: (value: string) => string
):
  | { status: "unconfigured" }
  | { status: "invalid"; reason: "invalid_url" | "insecure_url" | "invalid_auth" }
  | { status: "configured"; url: string; authHeader?: string };
export function validateGateway(
  channel: "email" | "sms" | "signal" | "whatsapp",
  raw: string,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): boolean;
export function resolveGatewayConfigSync(
  channel: "email" | "sms" | "signal" | "whatsapp",
  map: Record<string, string>,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
  decodeStrict?: (value: string) => string
): { api: { status: "configured"; url: string; authHeader?: string }; raw: string } | null;
export function isValidAppriseEmailFrom(from: string): boolean;
export function resolveTelegramBotCredentialsSync(
  map: Record<string, string>,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
  respectEnabledToggle?: boolean,
  decodeStrict?: (value: string) => string
):
  | { status: "unconfigured" }
  | { status: "disabled"; botId?: string; botUsername?: string }
  | { status: "invalid"; reason: "invalid_token" | "missing_bot_identity" }
  | { status: "configured"; botToken: string; botId: string; botUsername: string };
export function allowedPersonalProviders(map: Record<string, string>, role: string): string[];
export function decodePersonalEndpointSync(
  row: { destination: string; userId: string; providerKey: string | null },
  server: string,
  decodeStrict: (value: string) => string
): string | null;
export function passkeyOriginSync(
  map: Record<string, string>,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): { origin: string; rpID: string } | null;
export function safeOidcEndpoint(
  url: URL,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): boolean;
export function resolveEffectiveEmailProvider(
  map: Record<string, string>,
  env?: Record<string, string | undefined>
): EffectiveEmailProvider;
export function resolveEffectiveSmsProvider(
  map: Record<string, string>,
  env?: Record<string, string | undefined>,
  options?: PolicyOptions
): EffectiveSmsProvider;
export function matchesEnvironmentSmtpHost(
  map: Record<string, string>,
  host: string,
  env?: Record<string, string | undefined>
): boolean;
export function hasCompleteSmtpCredentials(user?: string, pass?: string): boolean;
export function resolveSmtpPassword(
  map: Record<string, string>,
  host: string,
  env?: Record<string, string | undefined>,
  decodeStrict?: (value: string) => string
): string | null;
export function resolveSmtpConfig(
  map: Record<string, string>,
  env?: Record<string, string | undefined>,
  decodeStrict?: (value: string) => string
): { host: string; port: number; secure: boolean; user: string; pass?: string } | null;
export function resolveEffectiveDeliveryDetails(
  map: Record<string, string>,
  env?: Record<string, string | undefined>,
  options?: PolicyOptions
): {
  emailSelection: EffectiveEmailProvider;
  smsSelection: EffectiveSmsProvider;
  from: string;
  smtpValid: boolean;
  smtpConfig: ReturnType<typeof resolveSmtpConfig>;
  cloudflareApiValid: boolean;
  cloudflareApiConfig: { accountId: string; apiToken: string } | null;
  appriseApi: ReturnType<typeof resolveAppriseConfigSync>;
  appriseEmailGateway: ReturnType<typeof resolveGatewayConfigSync>;
  appriseEmailValid: boolean;
  appriseSmsGateway: ReturnType<typeof resolveGatewayConfigSync>;
  appriseSmsValid: boolean;
  emailOperational: boolean;
  smsEnabled: boolean;
  smsOperational: boolean;
  decrypt: (value: string) => string;
};
export function resolveEffectiveAuthRoutesSync(
  map: Record<string, string>,
  env?: Record<string, string | undefined>,
  options?: PolicyOptions
): {
  routes: Record<string, Record<string, unknown>>;
  details: ReturnType<typeof resolveEffectiveDeliveryDetails>;
};
export function normalizeLoginSource(service: string, value: string): string | null;
export function supportsDestinationSync(
  map: Record<string, string>,
  env: Record<string, string | undefined>,
  service: string,
  destination: string,
  options?: PolicyOptions
): boolean;
export function evaluateAdminEligibility(
  admins: unknown[],
  map: Record<string, string>,
  env?: Record<string, string | undefined>,
  options?: PolicyOptions
): {
  totalAdmins: number;
  pendingAdmins: number;
  viablePendingAdmins: number;
  viableAdmins: number;
  losingAdmins: number;
  hasViableAdmin: boolean;
  routes: Record<string, Record<string, unknown>>;
  details: ReturnType<typeof resolveEffectiveDeliveryDetails>;
};
export function detectLegacyTransportStatus(
  map: Record<string, string>,
  env?: Record<string, string | undefined>,
  options?: PolicyOptions
): LegacyTransportStatus;
export function configDigestValue(secret: string, domain: string, ...values: string[]): string;
export function encryptConfigValue(text: string, secret: string): string;
