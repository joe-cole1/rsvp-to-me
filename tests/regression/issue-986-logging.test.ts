// #986/#999 root cause: unrestricted metadata, error properties and stack text
// could bypass key-based masking, even when the raw error message was omitted.
import { format } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { logger, safeErrorFields, logSafe } from "@/lib/logger";
import { logRequestError } from "@/lib/request-logging";
import { deliveryErrorFields, EmailDeliveryError } from "@/lib/delivery-error";
const sentinel = "PRIVATE_CANARY";
const calls: string[] = [];
beforeEach(() => {
  calls.length = 0;
  for (const k of ["debug", "info", "log", "warn", "error"] as const)
    vi.spyOn(console, k).mockImplementation((...args) => {
      calls.push(format(...args));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  expect(calls.join("\n")).not.toContain(sentinel);
});
it("keeps only approved diagnostics, including at debug level", async () => {
  vi.resetModules();
  vi.stubEnv("LOG_LEVEL", "debug");
  const { logger } = await import("@/lib/logger");
  const error = Object.assign(new Error(sentinel), {
    name: sentinel,
    stack: "    at " + sentinel,
    code: sentinel,
    digest: sentinel,
    meta: { token: sentinel },
    cause: { code: "ECONNREFUSED", message: sentinel },
  });
  logger.debug("effects.search_failed", safeErrorFields(error));
  expect(calls.map((s) => JSON.parse(s).meta)).toEqual([{ error: "Error", code: "ECONNREFUSED" }]);
  expect(safeErrorFields({ code: 123456, cause: { cause: { code: "EIO" } } })).toEqual({
    error: "object",
  });
  expect(safeErrorFields({ code: "P9999" })).toEqual({ error: "object" });
  expect(safeErrorFields({ errorCode: "P1001", cause: { code: "EIO" } })).toEqual({
    error: "object",
    code: "P1001",
  });
  expect(
    deliveryErrorFields(new EmailDeliveryError({ status: "uncertain", reason: "unconfirmed" }))
  ).toMatchObject({ outcome: "uncertain", reason: "unconfirmed" });
});
it("never coerces or traverses untrusted data and cannot be tricked by prototype keys", () => {
  const cycle: Record<string, unknown> = {};
  cycle.cause = cycle;
  expect(logSafe("guestRSVP")(cycle)).toBeNull();
  const hostile = {
    get code() {
      throw new Error(sentinel);
    },
    toJSON() {
      throw new Error(sentinel);
    },
  };
  expect(logSafe("guestRSVP")(hostile)).toBeNull();
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  expect(logSafe("guestRSVP")(revoked.proxy)).toBeNull();
  const unsafe = logger.error as (name: string, value: unknown) => void;
  for (const event of [sentinel, "constructor", "__proto__"]) unsafe(event, cycle);
  unsafe("backup.failed", { error: "Error", reason: sentinel });
  unsafe("effects.search_failed", {
    get error() {
      throw new Error(sentinel);
    },
  });
  unsafe("effects.search_failed", {
    error: "Error",
    nested: cycle,
    extra: hostile,
    command: sentinel,
  });
  expect(calls.slice(3, 8).map((s) => JSON.parse(s).message)).toEqual(
    Array(5).fill("logging.invalid_event")
  );
  expect(JSON.parse(calls[8]).meta).toEqual({ error: "Error" });
});
it("only accepts numeric framework digests and known routes", () => {
  for (const digest of [sentinel, { toString: () => sentinel }, "12345678901", "123\n", "1234"]) {
    logRequestError(
      { digest },
      { method: sentinel, headers: {} },
      { routePath: "/" + sentinel, routeType: "action" }
    );
  }
  expect(calls.map((s) => JSON.parse(s).meta.digest)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    "1234",
  ]);
  expect(JSON.parse(calls[0]).meta).toMatchObject({ method: "OTHER", route: "unknown" });
});
it("filters lower severities without changing rejection semantics", async () => {
  vi.resetModules();
  vi.stubEnv("LOG_LEVEL", "error");
  const { logSafe, logger } = await import("@/lib/logger");
  expect(logSafe("guestRSVP")(sentinel)).toBeNull();
  logger.info("db.initializing");
  logger.error("sms.config_failed", safeErrorFields(sentinel));
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0]).message).toBe("sms.config_failed");
});
