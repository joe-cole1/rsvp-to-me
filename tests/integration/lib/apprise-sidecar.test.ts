import { gatewayRequest } from "@/lib/apprise/gateways";
import english from "@/messages/en-US.json";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildReviewedProviderUrl,
  buildWhatsAppTemplateUrl,
  type ReviewedProviderInput,
} from "@/lib/apprise/builders";
import { renderWhatsAppTemplateParams } from "@/lib/apprise/whatsapp";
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
    apprise: {
      image: string;
      environment: Record<string, string>;
      healthcheck: { test: string[] };
    };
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
const SENTINEL_SLACK_TOKEN = "SENTINELSLACKTOKENSEGMENT993";
const SENTINEL_TGRAM_TOKEN = "999999:SENTINEL_TGRAM_REJECTED_993";
const SENTINEL_BODY = "SENTINEL_MSG_BODY_993";

function expandComposeEnv(rawValue: unknown): string {
  const str = String(rawValue ?? "");
  const match = /^\$\{([A-Z0-9_]+):-([^}]*)\}$/.exec(str);
  return match ? match[2] : str;
}

function buildComposeAppriseEnvFlags(): string[] {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(COMPOSE.services.apprise.environment)) {
    env[key] = expandComposeEnv(value);
  }
  env.APPRISE_AUTH_REQUIRED = "yes";
  env.APPRISE_USER = AUTH_USER;
  env.APPRISE_PASSWORD = AUTH_PASS;
  return Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
}

function getComposeHealthcheckShell(): string {
  const testCmd = COMPOSE.services.apprise.healthcheck.test;
  const raw = Array.isArray(testCmd) ? (testCmd[1] ?? "") : "";
  return raw.replaceAll("$$", "$");
}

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
    docker(["network", "create", "--internal", defaultNet]);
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
      "--dns",
      "127.0.0.1",
      "--add-host",
      "hooks.slack.com:127.0.0.1",
      "--add-host",
      "api.telegram.org:127.0.0.1",
      "-p",
      "127.0.0.1::8000",
      "--user",
      "1000:1000",
      "--cap-drop",
      "ALL",
      "--read-only",
      "--security-opt",
      "no-new-privileges:true",
      "--tmpfs",
      "/tmp:mode=1777",
      "--tmpfs",
      "/config:uid=1000",
      "--tmpfs",
      "/attach:uid=1000",
      ...buildComposeAppriseEnvFlags(),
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

    // 6. Genuine parser-rejected (HTTP 400) Slack and Telegram URLs must map to
    // uncertain and never leak credentials on stdout or stderr
    const rejectedFixtures = [
      `slack://bad/${SENTINEL_SLACK_TOKEN}`,
      `tgram://not-a-bot-id:${SENTINEL_TGRAM_TOKEN}/987654321`,
    ];
    for (const urls of rejectedFixtures) {
      const rawRes = await fetch(`${appriseBaseUrl}/notify`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Apprise-Log-Level": "error",
          Authorization: authConfig.status === "configured" ? authConfig.authHeader! : "",
        },
        body: JSON.stringify({ urls, body: SENTINEL_BODY }),
      });
      expect(rawRes.status).toBe(400);

      await expect(
        sendAppriseNotification(authConfig, { urls, body: SENTINEL_BODY })
      ).resolves.toEqual({ status: "uncertain", reason: "unconfirmed" });
    }

    const hits = inspectMockHits();
    expect(hits.filter((h) => h.includes("/ok-test"))).toHaveLength(1);
    expect(hits.some((h) => h.includes("/fail-test"))).toBe(true);
    expect(hits.some((h) => h.includes("/redirect-test"))).toBe(true);
    expect(hits.some((h) => h.includes("/followed"))).toBe(false);

    const logResult = spawnSync("docker", ["logs", appriseId], { encoding: "utf8" });
    expect(logResult.status).toBe(0);
    const combinedLogs = `${logResult.stdout ?? ""}\n${logResult.stderr ?? ""}`;
    for (const secret of [
      AUTH_PASS,
      SENTINEL_URL_TOKEN,
      SENTINEL_SLACK_TOKEN,
      SENTINEL_TGRAM_TOKEN,
      SENTINEL_BODY,
    ]) {
      expect(combinedLogs).not.toContain(secret);
    }
  }, 60_000);

  it("runs the Compose healthcheck command under auth and rejects blank APPRISE_USER", () => {
    const healthcheckShell = getComposeHealthcheckShell();
    expect(healthcheckShell).toContain("APPRISE_AUTH_REQUIRED");
    expect(() => docker(["exec", appriseId, "sh", "-c", healthcheckShell])).not.toThrow();
    expect(() =>
      docker(["exec", "-e", "APPRISE_AUTH_REQUIRED=true", appriseId, "sh", "-c", healthcheckShell])
    ).not.toThrow();
    expect(() =>
      docker(["exec", "-e", "APPRISE_USER=", appriseId, "sh", "-c", healthcheckShell])
    ).toThrow();
    expect(() =>
      docker([
        "exec",
        "-e",
        "APPRISE_AUTH_REQUIRED=true",
        "-e",
        "APPRISE_USER=",
        appriseId,
        "sh",
        "-c",
        healthcheckShell,
      ])
    ).toThrow();
  });

  it("captures exactly one provider recipient for each expanded gateway without network access", () => {
    const phone = "+15551234568";
    const requests = [
      gatewayRequest("signal", "signals://example.org/+15551234567", phone, "Example body"),
      gatewayRequest(
        "sms",
        "twilio://AC" + "0".repeat(32) + ":" + "1".repeat(32) + "@+15551234567",
        phone,
        "Example body"
      ),
      gatewayRequest("sms", "msgbird://" + "a".repeat(25) + "/+15551234567", phone, "Example body"),
      gatewayRequest(
        "whatsapp",
        "whatsapp://" + "a".repeat(120) + "@123456789012345",
        phone,
        english.Ui.Notifications.testNotice
      ),
      gatewayRequest(
        "email",
        "mailtos://test:pass@smtp.example.org:587?mode=starttls",
        "guest@example.org",
        "",
        {
          from: "Site <me@example.org>",
          replyTo: "host@example.org",
          subject: "Subject",
          html: '<html><body><a href="https://example.org/start">Open</a></body></html>',
        }
      ),
    ];
    const script = `
import apprise,json,sys,inspect,email,email.policy
from unittest.mock import patch
with patch('socket.socket.connect',side_effect=RuntimeError('Network prohibited')):
 for i,req in enumerate(json.loads(sys.argv[1])):
  a=apprise.Apprise()
  assert a.add(req["urls"]) and len(a)==1
  plugin=a[0]
  if i<4:
   with patch('requests.post') as post:
    post.return_value.status_code=200
    assert plugin.notify(body=req["body"]) and post.call_count==1
    data=post.call_args.kwargs['data']
    if isinstance(data,str): data=json.loads(data)
    phone="+15551234568"
    if i==0: assert data["recipients"]==[phone] and data["message"]==req["body"]
    if i==1: assert data["To"]==phone and data["Body"]==req["body"]
    if i==2: assert data["recipients"]==phone and data["body"]==req["body"]
    if i==3: assert data["messaging_product"]=="whatsapp" and data["to"]==phone and data["type"]=="template" and data["template"]["name"]=="hello_world" and data["template"]["language"]["code"]=="en_US" and "components" not in data["template"]
  else:
   with patch.object(inspect.getmodule(type(plugin)),"AppriseSMTPController") as controller:
    smtp=controller.return_value.__enter__.return_value
    smtp.sendmail.return_value=True
    assert a.notify(body=req["body"],title=req["title"],body_format=apprise.NotifyFormat.HTML)
    assert smtp.sendmail.call_count==1
    sender,to,body=smtp.sendmail.call_args.args[:3]
    assert list(to)==["guest@example.org"]
    msg=email.message_from_bytes(body if isinstance(body,bytes) else body.encode(),policy=email.policy.default)
    assert msg["Subject"]=="Subject" and msg["Reply-To"].addresses[0].addr_spec=="host@example.org"
    assert len(msg["To"].addresses)==1 and not msg["Cc"] and not msg["Bcc"]
    for kind in ["plain","html"]:
     assert "https://example.org/start" in msg.get_body(preferencelist=(kind,)).get_content()
`;
    docker(["exec", appriseId, "python3", "-c", script, JSON.stringify(requests)]);
  });
  it("parses all 6 reviewed personal provider builder URLs in Apprise 2.2.0", () => {
    const providerInputs: ReviewedProviderInput[] = [
      {
        provider: "discord",
        webhookId: "123456789012345678",
        webhookToken: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
      },
      {
        provider: "pushover",
        userKey: "uQiRzpo4DXghDmr9QzzfQu27cmVRsG",
        apiToken: "azGDORePK8gMaC0QOYAMyEEuzJnyUi",
        device: "pixel-9",
      },
      {
        provider: "ntfy",
        topic: "rsvp_alerts",
        token: "tk_abcdefghijklmnop",
      },
      {
        provider: "slack",
        tokenA: "T00000000",
        tokenB: "B00000000",
        tokenC: "XXXXXXXXXXXXXXXXXXXXXXXX",
      },
      {
        provider: "pushbullet",
        accessToken: "o.1234567890abcdef1234567890",
        deviceId: "device-1",
      },
      {
        provider: "telegram",
        botToken: "123456789:AAHfiqksKZ8WmR2zSjiQ7_v4TMAKdiHm9T0",
        chatId: "987654321",
      },
    ];

    const urls = providerInputs.map((input) => buildReviewedProviderUrl(input));
    const pyCheck =
      "import json, sys, apprise\n" +
      "from unittest.mock import patch\n" +
      "urls = json.loads(sys.argv[1])\n" +
      "a = apprise.Apprise()\n" +
      "assert all(a.add(u) for u in urls) and len(a) == len(urls)\n" +
      "rendered = [p.url() for p in a]\n" +
      "assert any('pixel-9' in r for r in rendered)\n" +
      "assert any('device-1' in r for r in rendered)\n" +
      "with patch('socket.socket.connect', side_effect=RuntimeError('Network prohibited')):\n" +
      "  for plugin in a:\n" +
      "    with patch('requests.Session.request') as req:\n" +
      "      req.return_value.status_code = 200\n" +
      "      req.return_value.text = 'ok'\n" +
      "      req.return_value.content = b'{\"ok\": true}'\n" +
      "      plugin.notify(body='Phase 5C notice')\n" +
      "      assert req.call_count == 1\n";
    expect(() =>
      docker(["exec", appriseId, "python3", "-c", pyCheck, JSON.stringify(urls)])
    ).not.toThrow();
  });

  it("captures exact Meta Graph template JSON for all WhatsApp operations in Apprise 2.2.0", async () => {
    const gatewayRaw = "whatsapp://EAA1234567890abcdefghij@123456789012345";
    const phone = "+15551234568";
    const cases: Array<{
      url: string;
      templateName: string;
      lang: string;
      params: string[];
      summaryBody: string;
    }> = [];

    cases.push({
      url: buildWhatsAppTemplateUrl({
        gatewayRaw,
        to: phone,
        templateName: "hello_world",
        language: "en_US",
        params: [],
      }),
      templateName: "hello_world",
      lang: "en_US",
      params: [],
      summaryBody: "Test notice",
    });

    const opInputs = [
      { op: "invitation" as const, guestName: "Ada", eventTitle: "Summer Party" },
      { op: "confirmation" as const, guestName: "Ada", eventTitle: "Summer Party" },
      { op: "approval" as const, guestName: "Ada", eventTitle: "Summer Party" },
      { op: "updates" as const, eventTitle: "Summer Party", updateBody: "Bring sunscreen" },
      { op: "reminders" as const, eventTitle: "Summer Party" },
      {
        op: "host_alerts" as const,
        eventTitle: "Summer Party",
        rsvpStatusCounts: "Going: 4 · Maybe: 1 · No: 0",
      },
    ];
    for (const item of opInputs) {
      const rendered = await renderWhatsAppTemplateParams(item.op, "de-DE", item);
      const templateName = `rsvp_${item.op}`;
      cases.push({
        url: buildWhatsAppTemplateUrl({
          gatewayRaw,
          to: phone,
          templateName,
          language: "de_DE",
          params: rendered.params,
        }),
        templateName,
        lang: "de_DE",
        params: rendered.params,
        summaryBody: rendered.summaryBody,
      });
    }

    const script = `
import apprise, json, sys
from unittest.mock import patch
with patch('socket.socket.connect', side_effect=RuntimeError('Network prohibited')):
  for case in json.loads(sys.argv[1]):
    a = apprise.Apprise()
    assert a.add(case["url"]) and len(a) == 1
    with patch('requests.post') as post:
      post.return_value.status_code = 200
      assert a[0].notify(body=case["summaryBody"]) and post.call_count == 1
      data = post.call_args.kwargs['data']
      if isinstance(data, str):
        data = json.loads(data)
      assert data["messaging_product"] == "whatsapp"
      assert data["to"] == "${phone}"
      assert data["type"] == "template"
      tpl = data["template"]
      assert tpl["name"] == case["templateName"]
      assert tpl["language"]["code"] == case["lang"]
      if not case["params"]:
        assert "components" not in tpl
      else:
        expected = [{"type": "text", "text": p} for p in case["params"]]
        assert tpl["components"] == [{"type": "body", "parameters": expected}]
`;
    docker(["exec", appriseId, "python3", "-c", script, JSON.stringify(cases)]);
  });

  it("isolates the Apprise sidecar from postgres:5432 on the default network by name and IP", () => {
    expect(() =>
      docker([
        "exec",
        appriseId,
        "python3",
        "-c",
        "import socket; socket.create_connection(('postgres', 5432), 2)",
      ])
    ).toThrow();

    const postgresIp = docker([
      "inspect",
      "-f",
      "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
      postgresId,
    ]);
    expect(postgresIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    expect(() =>
      docker([
        "exec",
        appriseId,
        "python3",
        "-c",
        `import socket; socket.create_connection((${JSON.stringify(postgresIp)}, 5432), 2)`,
      ])
    ).toThrow();
  });
});
