// #349 / CodeQL alert #12: checking a URL's visible hostname alone did not
// constrain the address used by the DNS lookup or prevent redirects.
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestWorkerEmail } from "@/lib/worker-email";

const { lookup, request } = vi.hoisted(() => ({
  lookup: vi.fn(),
  request:
    vi.fn<(options: RequestOptions, onResponse: (res: IncomingMessage) => void) => EventEmitter>(),
}));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ request }));

const base = "https://mailer.example.com";
const publicAddress = { address: "1.1.1.1", family: 4 };
const signal = () => new AbortController().signal;
const send = (url = base, abortSignal = signal()) =>
  requestWorkerEmail(url, "fixture-secret", { subject: "test" }, abortSignal);

function respond(status: number, chunks = [Buffer.from('{"ok":true}')]) {
  const requestBody = vi.fn<(body: string) => void>();
  request.mockImplementation((_options, onResponse) => {
    const req = Object.assign(new EventEmitter(), {
      end(body: string) {
        requestBody(body);
        const res = Object.assign(Readable.from(chunks), {
          statusCode: status,
          headers: { location: "https://other.example.com" },
        });
        onResponse(res as IncomingMessage);
      },
    });
    return req;
  });
  return requestBody;
}

beforeEach(() => {
  vi.resetAllMocks();
  lookup.mockResolvedValue([publicAddress]);
});

describe("Cloudflare Worker outbound request boundary", () => {
  it.each([
    "http://mailer.example.com",
    "https://mailer.example.com:8443",
    "https://mailer.example.com?arg=value",
    "https://mailer.example.com#fragment",
    "https://localhost.",
  ])("rejects a URL outside the Worker configuration policy before DNS", async (url) => {
    await expect(send(url)).resolves.toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    { addresses: [] },
    { addresses: [{ address: "127.0.0.1", family: 4 }] },
    { addresses: [publicAddress, { address: "10.0.0.1", family: 4 }] },
    { addresses: [{ address: "fc00::1", family: 6 }] },
    { addresses: [{ address: "::ffff:127.0.0.1", family: 6 }] },
    { addresses: [{ address: "2001:db8::1", family: 6 }] },
  ])(
    "does not open a connection unless every resolved address is public",
    async ({ addresses }) => {
      lookup.mockResolvedValue(addresses);
      await expect(send()).resolves.toBeNull();
      expect(request).not.toHaveBeenCalled();
    }
  );

  it.each([publicAddress, { address: "2606:4700:4700::1111", family: 6 }])(
    "connects to the checked address while preserving the custom TLS and HTTP hostname",
    async (address) => {
      lookup.mockResolvedValue([address]);
      const body = respond(200);
      const result = await send(base + "/mail/");
      expect(lookup).toHaveBeenCalledExactlyOnceWith("mailer.example.com", { all: true });
      expect(request).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          hostname: address.address,
          family: address.family,
          servername: "mailer.example.com",
          rejectUnauthorized: true,
          path: "/mail/send",
          port: 443,
          method: "POST",
          headers: expect.objectContaining({ Host: "mailer.example.com" }),
        }),
        expect.any(Function)
      );
      expect(JSON.parse(body.mock.calls[0][0])).toEqual({ subject: "test" });
      expect(await result?.json()).toEqual({ ok: true });
    }
  );

  it("does not follow a redirect or resolve the redirect hostname", async () => {
    respond(307);
    await expect(send()).resolves.toMatchObject({ status: 307, ok: false });
    expect(lookup).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  });

  it("does not connect when the deadline expires during DNS resolution", async () => {
    const controller = new AbortController();
    lookup.mockImplementation(async () => {
      controller.abort();
      return [publicAddress];
    });
    await expect(send(base, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(request).not.toHaveBeenCalled();
  });

  it("bounds the acknowledgement read", async () => {
    respond(200, [Buffer.alloc(64 * 1024), Buffer.from("x")]);
    await expect(send()).rejects.toThrow("acknowledgement is too large");
  });
});
