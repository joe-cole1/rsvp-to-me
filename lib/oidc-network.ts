import "server-only";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import type { CustomFetch } from "openid-client";
import { isPublicAddress } from "./public-address";

const privateRanges = new BlockList();
privateRanges.addSubnet("10.0.0.0", 8);
privateRanges.addSubnet("172.16.0.0", 12);
privateRanges.addSubnet("192.168.0.0", 16);
privateRanges.addSubnet("fc00::", 7, "ipv6");

function hostname(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, "");
}

function privateOrigin(url: URL) {
  const trusted = process.env.OIDC_PRIVATE_ORIGIN?.trim();
  return trusted === url.origin || trusted === url.origin + "/";
}

export function permittedAddress(url: URL, address: string) {
  const family = isIP(address);
  if (!family) return false;
  return (
    isPublicAddress(address) ||
    (privateOrigin(url) &&
      privateRanges.check(address, family === 6 ? "ipv6" : "ipv4") &&
      !address.toLowerCase().includes(":ffff:"))
  );
}

export function safeEndpoint(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  if (url.port && !privateOrigin(url)) return false;
  const host = hostname(url);
  if (isIP(host)) return permittedAddress(url, host);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".")) return false;
  return privateOrigin(url) || (host.includes(".") && !host.endsWith(".local"));
}

// Pin the checked address while verifying TLS against the configured host.
// No redirect, including a redirect to another approved origin, is followed.
export function providerTransport(origins: ReadonlySet<string>): CustomFetch {
  return async (input, options) => {
    const url = new URL(input);
    if (!safeEndpoint(url) || !origins.has(url.origin)) throw new Error("Invalid OIDC endpoint");
    const host = hostname(url);
    const signal = AbortSignal.any([
      AbortSignal.timeout(8000),
      ...(options.signal ? [options.signal] : []),
    ]);
    signal.throwIfAborted();
    const rows = await new Promise<Awaited<ReturnType<typeof addresses>>>((resolve, reject) => {
      const abort = () => reject(new Error("OIDC timeout"));
      signal.addEventListener("abort", abort, { once: true });
      addresses(host)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", abort));
    });
    signal.throwIfAborted();
    if (!rows.length || rows.some(({ address }) => !permittedAddress(url, address)))
      throw new Error("Unavailable OIDC endpoint");
    const { address, family } = rows.find((row) => row.family === 4) ?? rows[0];
    const { method, body } = options;
    if (method !== "GET" && method !== "POST") throw new Error("Invalid OIDC method");
    if (body != null && !(body instanceof URLSearchParams)) throw new Error("Invalid OIDC body");
    const payload = body?.toString();
    return new Promise<Response>((resolve, reject) => {
      const req = request(
        {
          hostname: address,
          family,
          port: Number(url.port || 443),
          path: url.pathname + url.search,
          method,
          signal,
          agent: false,
          servername: isIP(host) ? "" : host,
          rejectUnauthorized: true,
          checkServerIdentity: (_, cert) => checkServerIdentity(host, cert),
          headers: {
            ...options.headers,
            Host: url.host,
            ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
          },
        },
        (res) => {
          if (!res.statusCode || res.statusCode !== 200) {
            res.destroy();
            reject(new Error("OIDC request failed"));
            return;
          }
          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on("error", reject);
          res.on("data", (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 256 * 1024) res.destroy(new Error("OIDC response too large"));
            else chunks.push(chunk);
          });
          res.on("end", () =>
            resolve(
              new Response(Buffer.concat(chunks), {
                headers: { "content-type": res.headers["content-type"] ?? "" },
              })
            )
          );
        }
      );
      req.once("error", reject);
      req.end(payload);
    });
  };
}

function addresses(host: string) {
  return lookup(host, { all: true });
}
