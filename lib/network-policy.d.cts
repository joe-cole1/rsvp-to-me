export function isPublicAddress(address: string): boolean;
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
export function oidcPrivateOrigin(
  url: URL,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): boolean;
export function permittedOidcAddress(
  url: URL,
  address: string,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): boolean;
export function safeOidcEndpoint(
  url: URL,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): boolean;
