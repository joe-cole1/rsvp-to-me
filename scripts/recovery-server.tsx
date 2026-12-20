/* eslint-disable @next/next/no-head-element -- Standalone HTML served before Next.js starts. */
import "dotenv/config";
import { realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  advance,
  isFormContentType,
  origin,
  readForm,
  recoveryRedirectLocation,
  sessionCookie,
  view,
} from "../lib/recovery/flow";
import { cookieName, recoveryPath } from "../lib/recovery/grant";
import { startRecovery } from "../lib/recovery/operator";
import { Wizard } from "../lib/recovery/Wizard";
import { APP_SHELL, APP_SHELL_THEME } from "../lib/theme";
import { resolveLocale, LOCALE_COOKIE } from "../i18n/config";
import { db } from "../lib/db";
import readiness from "./check-v3-readiness.cjs";

export function createRecoveryRequestHandler(options?: {
  onComplete?: () => Promise<void> | void;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  let complete = false;
  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("Cache-Control", "no-store");
    // A no-referrer POST carries Origin: null even from our own form.
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const cookie = (key: string) =>
        req.headers.cookie
          ?.split(/;\s*/)
          .find((c) => c.startsWith(key + "="))
          ?.slice(key.length + 1) || "";
      const token = cookie(cookieName);
      if (req.method === "GET" && url.pathname === "/api/health") {
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ status: "maintenance" }));
        return;
      }
      if (req.method === "POST" && url.pathname === recoveryPath + "/submit" && !complete) {
        if (req.headers.origin !== origin() || !isFormContentType(req.headers["content-type"])) {
          res.writeHead(403).end();
          return;
        }
        const form = await readForm(req);
        const next = await advance(form, token, true);
        res.setHeader("Set-Cookie", sessionCookie(next.token));
        if (next.status !== "done") {
          res
            .writeHead(303, {
              Location: recoveryRedirectLocation(next.status, form),
            })
            .end();
          return;
        }
        complete = true;
      } else if (req.method !== "GET") {
        res.writeHead(405).end();
        return;
      } else if (url.pathname !== recoveryPath) {
        res.writeHead(302, { Location: recoveryPath }).end();
        return;
      }
      const locale = resolveLocale(cookie(LOCALE_COOKIE));
      const content = await Wizard({
        state: complete ? null : await view(token, true),
        upgrade: true,
        locale,
        status: complete ? "done" : url.searchParams.get("status")?.replace(/^done$/, ""),
        provider: url.searchParams.get("provider") || undefined,
      });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
        "<!doctype html>" +
          renderToStaticMarkup(
            <html lang={locale}>
              <head>
                <title>RSVP to Me</title>
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <style>
                  {"body{margin:0;padding:20px;box-sizing:border-box;font:16px Arial,Helvetica,sans-serif;min-height:100vh;background:" +
                    APP_SHELL.pageBg +
                    ";color:" +
                    APP_SHELL_THEME.textPrimary +
                    "}a,button{cursor:pointer} :focus-visible{outline:3px solid white;outline-offset:3px}"}
                </style>
              </head>
              <body>{content}</body>
            </html>
          )
      );
    } catch {
      res.writeHead(400).end("Recovery unavailable. Please retry.");
    }
    if (complete) await options?.onComplete?.();
  };
}

async function main() {
  const result = await readiness.checkV3Readiness();
  // A normal start prepares recovery in the Next.js server (instrumentation.ts).
  if (result.ok) return;
  if (result.outcome !== 6 || result.reason !== "no_viable_admin_route") {
    process.exitCode = 1;
    return;
  }
  console.log(
    "[v3-readiness] Upgrade paused: no administrator can sign in. Open the site and follow Administrator recovery."
  );
  startRecovery();
  const server = createServer(
    createRecoveryRequestHandler({
      onComplete: async () => {
        if (server.listening) {
          server.close();
          await db.$disconnect();
          if (!(await readiness.checkV3Readiness()).ok) process.exitCode = 1;
        }
      },
    })
  );
  server.requestTimeout = 30000;
  server.listen(Number(process.env.PORT || 3000), "0.0.0.0");
}

function isDirectEntrypoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return (
      pathToFileURL(realpathSync(entry)).href ===
      pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href
    );
  } catch {
    return false;
  }
}

if (isDirectEntrypoint()) {
  main().catch(() => {
    console.error("[v3-readiness] Could not start recovery.");
    process.exitCode = 1;
  });
}
