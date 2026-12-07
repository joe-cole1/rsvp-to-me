import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkAppriseDetails,
  checkAppriseStatus,
  sendAppriseNotification,
} from "@/lib/apprise/client";
import { encodeAppriseBasicAuth, type ResolvedAppriseConfig } from "@/lib/apprise/config";

const { load } = createRequire(import.meta.url)("js-yaml") as {
  load: (yaml: string) => unknown;
};

type ComposeYaml = {
  services: {
    apprise: { image: string; environment: Record<string, string> };
    postgres: { image: string };
  };
};

const COMPOSE = load(readFileSync(resolve("docker-compose.yml"), "utf8")) as ComposeYaml;
const APPRISE_IMAGE = COMPOSE.services.apprise.image;
const POSTGRES_IMAGE = COMPOSE.services.postgres.image;
const RUN_ID = `${Date.now()}-${process.pid}`;
const AUTH_USER = "qc-user";
const AUTH_PASS = "SENTINEL_AUTH_PASS_993";
const SENTINEL_URL_TOKEN = "SENTINEL_BOT_TOKEN_993";
const SENTINEL_BODY = "SENTINEL_MSG_BODY_993";

const MOCK_SERVER_SCRIPT = String.raw`
import http.server, json, threading

hits = []
lock = threading.Lock()

class Handler(http.server.BaseHTTPRequestHandler):
    def _handle(self):
        if self.path == "/inspect":
            with lock:
                payload = json.dumps({"hits": list(hits)}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(payload)
            return
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b""
        topic = ""
        try:
            topic = str(json.loads(raw.decode("utf-8")).get("topic", ""))
        except Exception:
            topic = ""
        route = topic or self.path.lstrip("/")
        with lock:
            hits.append(f"{self.command} /{route}")
        if route.startswith("fail-test"):
            self.send_response(500)
            self.end_headers()
            self.wfile.write(b"upstream-error")
        elif route.startswith("redirect-test"):
            self.send_response(302)
            self.send_header("Location", "http://mock-target:8080/followed")
            self.end_headers()
        else:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"ok")

    do_GET = _handle
    do_POST = _handle
    def log_message(self, *args):
        pass

http.server.ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
`;

function docker(args: string[]): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60000,
  }).trim();
}

describe("Apprise live sidecar integration", () => {
  let defaultNet = "";
  let notifyNet = "";
  let postgresId = "";
  let mockId = "";
  let appriseId = "";
  let appriseBaseUrl = "";
  let authConfig: ResolvedAppriseConfig;

  beforeAll(async () => {
    const auth = encodeAppriseBasicAuth(`${AUTH_USER}:${AUTH_PASS}`);
    if (!auth.ok) throw new Error("Invalid fixture Basic Auth");

    defaultNet = `rsvp-apprise-default-${RUN_ID}`;
    notifyNet = `rsvp-apprise-notify-${RUN_ID}`;
    docker(["network", "create", defaultNet]);
    docker(["network", "create", notifyNet]);

    postgresId = docker([
      "run",
      "-d",
      "--network",
      defaultNet,
      "--network-alias",
      "postgres",
      "-e",
      "POSTGRES_USER=postgres",
      "-e",
      "POSTGRES_PASSWORD=apprise-qc-postgres",
      "-e",
      "POSTGRES_DB=rsvp_qc",
      POSTGRES_IMAGE,
    ]);

    mockId = docker([
      "run",
      "-d",
      "--network",
      notifyNet,
      "--network-alias",
      "mock-target",
      "--entrypoint",
      "python3",
      APPRISE_IMAGE,
      "-c",
      MOCK_SERVER_SCRIPT,
    ]);

    appriseId = docker([
      "run",
      "-d",
      "--network",
      notifyNet,
      "-p",
      "127.0.0.1::8000",
      "-e",
      "APPRISE_STATEFUL_MODE=disabled",
      "-e",
      "APPRISE_API_ONLY=yes",
      "-e",
      "APPRISE_REMINDER_ENABLED=no",
      "-e",
      "APPRISE_HTTP_REDIRECTS=no",
      "-e",
      "APPRISE_PLUGIN_PATHS=",
      "-e",
      "APPRISE_WORKER_COUNT=1",
      "-e",
      "APPRISE_ATTACH_SIZE=0",
      "-e",
      "APPRISE_RECURSION_MAX=0",
      "-e",
      "APPRISE_DENY_SERVICES=dbus,gnome,kde,macosx,windows,syslog,growl,lametric,xbmc,kodi,enigma2,json,xml,form",
      "-e",
      "APPRISE_AUTH_REQUIRED=yes",
      "-e",
      `APPRISE_USER=${AUTH_USER}`,
      "-e",
      `APPRISE_PASSWORD=${AUTH_PASS}`,
      APPRISE_IMAGE,
    ]);

    const portLine = docker(["port", appriseId, "8000/tcp"]).split("\n")[0];
    const port = portLine.split(":").pop()?.trim();
    if (!port) throw new Error("Failed to resolve mapped Apprise port");
    appriseBaseUrl = `http://127.0.0.1:${port}`;
    authConfig = { status: "configured", url: appriseBaseUrl, authHeader: auth.header };

    for (let i = 0; i < 30; i++) {
      try {
        docker(["exec", postgresId, "pg_isready", "-U", "postgres", "-d", "rsvp_qc"]);
        break;
      } catch {
        if (i === 29) throw new Error("Disposable postgres failed to become ready");
        await new Promise((r) => setTimeout(r, 1000));
      }
    }

    for (let i = 0; i < 30; i++) {
      try {
        docker([
          "exec",
          mockId,
          "python3",
          "-c",
          "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/inspect')",
        ]);
        break;
      } catch {
        if (i === 29) throw new Error("Disposable mock-target failed to become ready");
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    for (let i = 0; i < 30; i++) {
      const status = await checkAppriseStatus(authConfig);
      if (status.ok) break;
      if (i === 29)
        throw new Error(`Disposable apprise failed readiness: ${JSON.stringify(status)}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }, 120_000);

  afterAll(() => {
    for (const cid of [appriseId, mockId, postgresId]) {
      if (cid) {
        try {
          docker(["rm", "-fv", cid]);
        } catch {
          // Best-effort cleanup.
        }
      }
    }
    for (const net of [notifyNet, defaultNet]) {
      if (net) {
        try {
          docker(["network", "rm", net]);
        } catch {
          // Best-effort cleanup.
        }
      }
    }
  });

  function inspectMockHits(): string[] {
    const raw = docker([
      "exec",
      mockId,
      "python3",
      "-c",
      "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8080/inspect').read().decode())",
    ]);
    return (JSON.parse(raw) as { hits: string[] }).hits;
  }

  it("serves /status and /details with Accept: application/json and rejects ?format=json without it (421)", async () => {
    await expect(checkAppriseStatus(authConfig)).resolves.toEqual({ ok: true, status: 200 });

    const details = await checkAppriseDetails(authConfig);
    expect(details.ok).toBe(true);
    if (details.ok) {
      expect(details.status).toBe(200);
      expect(details.schemaCount).toBeGreaterThan(0);
    }

    const noAcceptRes = await fetch(`${appriseBaseUrl}/details?format=json`, {
      headers: { Authorization: authConfig.status === "configured" ? authConfig.authHeader! : "" },
    });
    expect(noAcceptRes.status).toBe(421);
  });

  it("enforces Basic Auth, maps real 200/400/424 responses, blocks redirects, and redacts logs", async () => {
    // 1. Missing and wrong Basic Auth -> 401 -> failed/rejected
    await expect(
      sendAppriseNotification(
        { status: "configured", url: appriseBaseUrl },
        { urls: "ntfy://mock-target:8080/ok-test", body: "unauth" }
      )
    ).resolves.toEqual({ status: "failed", reason: "rejected" });

    await expect(
      sendAppriseNotification(
        {
          status: "configured",
          url: appriseBaseUrl,
          authHeader: `Basic ${Buffer.from("qc-user:wrong-pass").toString("base64")}`,
        },
        { urls: "ntfy://mock-target:8080/ok-test", body: "wrong-auth" }
      )
    ).resolves.toEqual({ status: "failed", reason: "rejected" });

    // 2. Valid delivery -> 200 -> accepted
    await expect(
      sendAppriseNotification(authConfig, {
        urls: `ntfy://${SENTINEL_URL_TOKEN}@mock-target:8080/ok-test`,
        body: SENTINEL_BODY,
      })
    ).resolves.toEqual({ status: "accepted" });

    // 3. Denied json:// service -> 400 -> uncertain
    await expect(
      sendAppriseNotification(authConfig, {
        urls: "json://mock-target:8080/ok-test",
        body: SENTINEL_BODY,
      })
    ).resolves.toEqual({ status: "uncertain", reason: "unconfirmed" });

    // 4. Upstream 500 -> Apprise 424 -> uncertain
    await expect(
      sendAppriseNotification(authConfig, {
        urls: "ntfy://mock-target:8080/fail-test",
        body: SENTINEL_BODY,
      })
    ).resolves.toEqual({ status: "uncertain", reason: "unconfirmed" });

    // 5. Upstream 302 redirect -> blocked by APPRISE_HTTP_REDIRECTS=no -> 424 -> uncertain
    await expect(
      sendAppriseNotification(authConfig, {
        urls: "ntfy://mock-target:8080/redirect-test",
        body: SENTINEL_BODY,
      })
    ).resolves.toEqual({ status: "uncertain", reason: "unconfirmed" });

    const hits = inspectMockHits();
    expect(hits.filter((h) => h.includes("/ok-test"))).toHaveLength(1);
    expect(hits.some((h) => h.includes("/fail-test"))).toBe(true);
    expect(hits.some((h) => h.includes("/redirect-test"))).toBe(true);
    expect(hits.some((h) => h.includes("/followed"))).toBe(false);

    const logs = execFileSync("docker", ["logs", appriseId], { encoding: "utf8" });
    expect(logs).not.toContain(AUTH_PASS);
    expect(logs).not.toContain(SENTINEL_URL_TOKEN);
    expect(logs).not.toContain(SENTINEL_BODY);
  }, 60_000);

  it("isolates the Apprise sidecar from postgres:5432 on the default network", () => {
    expect(() =>
      docker([
        "exec",
        appriseId,
        "python3",
        "-c",
        "import socket; socket.create_connection(('postgres', 5432), 2)",
      ])
    ).toThrow();
  });
});
