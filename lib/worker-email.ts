import "server-only";
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { checkServerIdentity } from "node:tls";

// A mail Worker needs public unicast destinations only. Exclude special-purpose
// and transition networks even when some individual allocations are routable.
const nonPublicIpv4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  nonPublicIpv4.addSubnet(network, prefix);
}

const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
const nonPublicIpv6 = new BlockList();
nonPublicIpv6.addSubnet("2001::", 23, "ipv6");
nonPublicIpv6.addSubnet("2001:db8::", 32, "ipv6");
nonPublicIpv6.addSubnet("2002::", 16, "ipv6");
nonPublicIpv6.addSubnet("3fff::", 20, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !nonPublicIpv4.check(address);
  return family === 6 && globalIpv6.check(address, "ipv6") && !nonPublicIpv6.check(address, "ipv6");
}

function workerDestination(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    const hostname = url.hostname.replace(/^\[|\]$|\.$/g, "");
    if (isIP(hostname)) {
      if (!isPublicAddress(hostname)) return null;
    } else if (
      !hostname.includes(".") ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".localhost")
    ) {
      return null;
    }
    return { url, hostname };
  } catch {
    return null;
  }
}

/** Configuration can be screened synchronously. Every send also checks DNS. */
export function isSafeWorkerUrl(value: string): boolean {
  return workerDestination(value) !== null;
}

const MAX_ACK_BYTES = 64 * 1024;

async function workerResponse(response: IncomingMessage) {
  const status = response.statusCode ?? 502;
  const ok = status >= 200 && status < 300;
  if (!ok) {
    // https.request never follows redirects. The error body is not needed.
    response.destroy();
    return { ok, status, json: async () => null };
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_ACK_BYTES) throw new Error("Email Worker acknowledgement is too large.");
    chunks.push(bytes);
  }
  return {
    ok,
    status,
    json: async (): Promise<unknown> => JSON.parse(Buffer.concat(chunks, size).toString("utf8")),
  };
}

export type WorkerEmailResponse = Awaited<ReturnType<typeof workerResponse>>;

/**
 * Resolve through the system resolver once, validate all results, and connect
 * directly to one checked address. Keep the configured hostname for HTTP and
 * certificate verification. Returning null means no request was started.
 */
export async function requestWorkerEmail(
  value: string,
  secret: string,
  payload: unknown,
  signal: AbortSignal
): Promise<WorkerEmailResponse | null> {
  const destination = workerDestination(value);
  if (!destination) return null;
  signal.throwIfAborted();
  const { url, hostname } = destination;
  const addresses = await lookup(hostname, { all: true }).catch(() => []);
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    return null;
  }
  const { address, family } = addresses.find((entry) => entry.family === 4) ?? addresses[0];
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: address,
        family,
        port: 443,
        path: url.pathname.replace(/\/+$/, "") + "/send",
        method: "POST",
        signal,
        agent: false,
        servername: isIP(hostname) ? "" : hostname,
        rejectUnauthorized: true,
        checkServerIdentity: (_, certificate) => checkServerIdentity(hostname, certificate),
        headers: {
          Host: url.host,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          Authorization: `Bearer ${secret}`,
        },
      },
      (response) => {
        workerResponse(response).then(resolve, reject);
      }
    );
    req.once("error", reject);
    req.end(body);
  });
}
