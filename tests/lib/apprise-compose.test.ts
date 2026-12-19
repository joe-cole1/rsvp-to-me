import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const { load } = createRequire(import.meta.url)("js-yaml") as {
  load: (yaml: string) => unknown;
};

type ComposeService = {
  image?: string;
  profiles?: string[];
  ports?: string[];
  networks?: string[];
  environment?: Record<string, unknown>;
  healthcheck?: { test?: unknown };
};

type ComposeFile = {
  services: Record<string, ComposeService>;
  networks?: Record<string, unknown>;
};

const PROD_COMPOSE_FILES = [
  "docker-compose.yml",
  "docker-compose.release.yml",
  "docker-compose.dev.yml",
] as const;

function readYaml<T>(relativePath: string): T {
  return load(readFileSync(resolve(relativePath), "utf8")) as T;
}

describe("Apprise Compose sidecar and Dependabot configuration", () => {
  it("pins the same immutable caronc/apprise digest across all production Compose files", () => {
    const images: string[] = [];

    for (const file of PROD_COMPOSE_FILES) {
      const compose = readYaml<ComposeFile>(file);
      const apprise = compose.services.apprise;
      expect(apprise, `${file} must define apprise`).toBeDefined();
      expect(apprise.profiles).toEqual(["apprise"]);
      expect(apprise.ports).toBeUndefined();
      expect(apprise.image).toMatch(/^caronc\/apprise:[^@\s]+@sha256:[0-9a-f]{64}$/);
      images.push(apprise.image!);

      expect(apprise.networks).toEqual(["notify"]);
      expect(compose.services.postgres.networks).toEqual(["default"]);
      expect(compose.services.app.networks).toEqual(["default", "notify"]);
      expect(compose.networks).toHaveProperty("default");
      expect(compose.networks).toHaveProperty("notify");

      expect(apprise.environment).toMatchObject({
        APPRISE_STATEFUL_MODE: "disabled",
        APPRISE_API_ONLY: "yes",
        APPRISE_REMINDER_ENABLED: "no",
        APPRISE_HTTP_REDIRECTS: "no",
        STRICT_MODE: "yes",
        ALLOWED_HOSTS: "${APPRISE_ALLOWED_HOSTS:-apprise localhost 127.0.0.1}",
        APPRISE_ATTACH_REJECT_URL: "internal 127.0.* localhost*",
        APPRISE_CONFIG_LOCK: "yes",
        APPRISE_ADMIN: "no",
        APPRISE_STATELESS_URLS: "",
        APPRISE_WORKER_TIMEOUT: "${APPRISE_WORKER_TIMEOUT:-60}",
        APPRISE_PLUGIN_PATHS: "/opt/apprise/disabled-plugins",
        APPRISE_WORKER_COUNT: "${APPRISE_WORKER_COUNT:-1}",
        APPRISE_ATTACH_SIZE: "0",
        APPRISE_RECURSION_MAX: "0",
        LOG_LEVEL: "ERROR",
      });

      expect(apprise).toMatchObject({
        user: "1000:1000",
        read_only: true,
        cap_drop: ["ALL"],
        security_opt: ["no-new-privileges:true"],
        tmpfs: expect.arrayContaining(["/tmp:mode=1777", "/config:uid=1000", "/attach:uid=1000"]),
      });
      const denied = String(apprise.environment?.APPRISE_DENY_SERVICES ?? "");
      for (const scheme of ["json", "xml", "form", "dbus"]) {
        expect(denied).toContain(scheme);
      }
      const healthcheck = JSON.stringify(apprise.healthcheck?.test);
      expect(healthcheck).toContain("127.0.0.1:8000/status");
      expect(healthcheck).toContain("[Yy]*|[Tt]*|1");
      expect(healthcheck).toContain('[ -n \\"$$APPRISE_USER\\" ]');
    }

    expect(new Set(images).size).toBe(1);
  });

  it("exposes Apprise on loopback only in docker-compose.override.yml under the apprise profile", () => {
    const override = readYaml<ComposeFile>("docker-compose.override.yml");
    expect(override.services.apprise.profiles).toEqual(["apprise"]);
    expect(override.services.apprise.ports).toEqual(["127.0.0.1:8000:8000"]);
  });

  it("tracks caronc/apprise updates in .github/dependabot.yml", () => {
    const dependabot = readYaml<{
      updates: Array<{
        "package-ecosystem": string;
        directory: string;
        allow?: Array<{ "dependency-name": string }>;
      }>;
    }>(".github/dependabot.yml");

    const composeJob = dependabot.updates.find(
      (job) => job["package-ecosystem"] === "docker-compose" && job.directory === "/"
    );
    expect(composeJob).toBeDefined();
    expect(composeJob?.allow).toEqual([{ "dependency-name": "caronc/apprise" }]);
  });
});
