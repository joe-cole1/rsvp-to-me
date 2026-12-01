import { vi } from "vitest";

/** Keep delivery-unit tests offline while preserving their provider fixtures. */
export async function mockWorkerEmailTransport() {
  const actual = await vi.importActual<typeof import("@/lib/worker-email")>("@/lib/worker-email");
  const requestWorkerEmail: typeof actual.requestWorkerEmail = (url, secret, payload, signal) =>
    fetch(url.replace(/\/+$/, "") + "/send", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
      body: JSON.stringify(payload),
    });
  return { ...actual, requestWorkerEmail };
}
