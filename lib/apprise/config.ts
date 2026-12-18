import "server-only";
import { getSystemConfigMap } from "@/lib/config";
import { decryptConfigStrict } from "@/lib/crypto";
import { resolveAppriseConfigSync } from "@/lib/delivery-policy.cjs";
import { logger, safeErrorFields } from "@/lib/logger";

export type ResolvedAppriseConfig =
  | { status: "unconfigured" }
  | { status: "invalid"; reason: "invalid_url" | "insecure_url" | "invalid_auth" }
  | { status: "configured"; url: string; authHeader?: string };

// URL, plaintext-host and Basic-auth rules live in lib/network-policy.cjs so the
// standalone readiness check applies exactly the rules the app does.
export {
  encodeAppriseBasicAuth,
  isAllowedPlaintextAppriseHost,
  validateAppriseApiUrl,
} from "@/lib/network-policy.cjs";

/**
 * Resolve Apprise sidecar URL and Basic Auth credentials with DB-over-env precedence.
 * Corrupt encrypted DB credentials fail closed as `invalid` rather than dropping auth.
 */
export async function resolveAppriseConfig(
  configMap?: Record<string, string>
): Promise<ResolvedAppriseConfig> {
  const map = configMap ?? (await getSystemConfigMap());
  return resolveAppriseConfigSync(map, process.env, (value) => {
    try {
      return decryptConfigStrict(value);
    } catch (error) {
      logger.warn("apprise.config.invalid_auth", safeErrorFields(error));
      throw error;
    }
  });
}
