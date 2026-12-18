import "server-only";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import type { CustomFetch } from "openid-client";
import { permittedOidcAddress, safeOidcEndpoint } from "./network-policy.cjs";

function hostname(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, "");
}

export function permittedAddress(url: URL, address: string) {
  return permittedOidcAddress(url, address, process.env);
}

export function safeEndpoint(url: URL) {
  return safeOidcEndpoint(url, process.env);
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
