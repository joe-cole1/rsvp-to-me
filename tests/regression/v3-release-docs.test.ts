// v3.0.0 QC: the guides named buttons, tabs and settings that the app does not have, told
// hosts that co-hosts can delete an event, and gave a backup command that ends in "Permission
// denied". The release notes listed the upgrade steps in an order that can't be followed.
//
// Root cause: nothing compared the guides with the message catalog or checked the links in the
// release notes. The backup command wrote into a folder that belongs to the app's own user.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import de from "@/messages/de-DE.json";
import en from "@/messages/en-US.json";
import es from "@/messages/es-ES.json";
import nl from "@/messages/nl-NL.json";

const read = (path: string) => readFileSync(path, "utf8");
const guides = ["docs/admin", "docs/host"].flatMap((folder) =>
  readdirSync(folder)
    .filter((name) => name.endsWith(".md"))
    .map((name) => `${folder}/${name}`)
);
const headings = (text: string) =>
  [...text.matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, "")
      .replaceAll(" ", "-")
  );
const notes = read(".github/release-notes/v3.0.0.md");

describe("labels in the guides", () => {
  // The screens add an emoji, an asterisk or capitals to some of them.
  const plain = (label: string) => label.toLowerCase().replace(/^[^\p{L}+]+|[\s*]+$/gu, "");
  const label = (key: string) =>
    key.split(".").reduce<unknown>((node, part) => (node as never)?.[part], en.Ui) as string;

  it.each([
    ["admin/admin.md", "Guest Check-Ins", "Admin.guestCheckIns"],
    ["admin/admin.md", "Open Host Registration", "Admin.openHostRegistration"],
    ["admin/admin.md", "Generate Host Invite Code", "Admin.generateHostInviteCode"],
    ["admin/admin.md", "Generate Code", "Admin.generateCode"],
    ["admin/admin.md", "SMTP Server", "Admin.smtpServer"],
    ["admin/admin.md", "Send test", "Notifications.gatewayTest"],
    ["admin/admin.md", "Backups to retain (rotation limit)", "Admin.backupsToRetainRotationLimit"],
    ["admin/admin.md", "Weekly (Sundays at midnight)", "Admin.backupPreset5"],
    ["admin/notifications.md", "Apprise API URL", "Admin.Notifications.appriseUrlLabel"],
    ["admin/notifications.md", "Apprise Basic Auth", "Admin.Notifications.appriseAuthLabel"],
    ["admin/notifications.md", "Send test message", "Admin.Notifications.sendTest"],
    ["admin/configuration.md", "Email Setup", "Admin.emailSetup"],
    ["admin/configuration.md", "Database backups", "Admin.databaseBackups"],
    ["admin/installation.md", "Database backups", "Admin.databaseBackups"],
    ["host/creating-an-event.md", "Event name", "Dashboard.eventName"],
    ["host/creating-an-event.md", "In person", "Event.LocationFields.person"],
    ["host/faq.md", "Event settings", "Event.SettingsPage.eventSettings"],
    ["host/guest-list.md", "Pending Approval", "Event.GuestListFilter.pendingApproval"],
    [
      "host/managing-rsvps.md",
      "Require host approval for each RSVP",
      "Event.RsvpOptionsPanel.requireHostApprovalEachRsvp",
    ],
    [
      "host/managing-rsvps.md",
      "Allow editing RSVPs after deadline",
      "Event.RsvpOptionsPanel.allowEditingRsvpsAfterDeadline",
    ],
    ["host/managing-rsvps.md", "Multiple choice", "Event.QuestionnairePanel.multipleChoice"],
    [
      "host/polls-potluck-comments.md",
      "Require RSVP (Going or Maybe) to respond",
      "Event.PollsPanel.requireRsvpVote",
    ],
  ])("%s names “%s” as the screen does", (guide, text, key) => {
    expect(plain(label(key))).toBe(plain(text));
    expect(read(`docs/${guide}`)).toMatch(
      new RegExp(`\\*\\*[^*\\n]*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`)
    );
  });

  it("no longer use labels that the screens don't have", () => {
    for (const guide of guides)
      // Its sections about older releases keep the labels of those releases.
      if (!guide.endsWith("upgrading.md"))
        for (const old of [
          "Create New Code",
          "**New Event**",
          "Test gateway",
          "Sidecar URL",
          "Magic link for",
          "Require RSVP to respond",
          "Approval Required",
          "Event Settings →",
          "RSVP Options",
        ])
          expect(read(guide), guide).not.toContain(old);
  });

  it("leave deleting an event to the original host", () => {
    const [can, cannot] = read("docs/host/co-hosting.md").split("## What Co-Hosts Can't Do");
    expect(can).not.toContain("Delete the event");
    expect(cannot).toContain("- Delete the event");
  });
});

describe("setup and backup instructions", () => {
  it("explain DISABLE_HSTS wherever a plain-HTTP address is suggested", () => {
    expect(headings(read("docs/admin/configuration.md"))).toContain("disable_hsts");
    for (const file of ["docs/admin/installation.md", "README.md"])
      expect(read(file), file).toContain("configuration.md#disable_hsts");
    expect(read(".env.example")).toContain('# DISABLE_HSTS="true"');
  });

  it("recreate the container to load new settings, in the guide and on the setup page", () => {
    const section = read("docs/admin/admin.md").split("### Method 1")[1].split("### Method 2")[0];
    expect(section).toContain("up -d --force-recreate app");
    expect(section).not.toContain("then restart the app");
    for (const [catalog, container, source] of [
      [en, "recreate the app container", "from source"],
      [de, "App-Container neu", "aus dem Quellcode"],
      [es, "vuelve a crear el contenedor", "código fuente"],
      [nl, "app-container opnieuw aan", "vanuit de broncode"],
    ] as const) {
      expect(catalog.Ui.Auth.setupConfigure).toMatch(new RegExp(container));
      expect(catalog.Ui.Auth.setupConfigure).toContain(source);
    }
  });

  it("write a manual backup to a new folder and stop if it exists", () => {
    const guide = read("docs/admin/installation.md");
    // The app's startup gives ./data/backups to its own user, so a shell can't write there.
    expect(guide).not.toMatch(/>\s*\.\/data\/backups\//);
    const blocks = [...guide.matchAll(/```bash\n([\s\S]*?)```/g)]
      .map(([, block]) => block.trim().split("\n"))
      .filter((lines) => lines.some((line) => line.includes("pg_dump")));
    expect(blocks).toHaveLength(2);
    for (const lines of blocks) {
      // `mkdir` without -p fails for an existing folder, and && then skips the rest.
      expect(lines[0]).toBe('mkdir "$HOME/rsvp-backup" &&');
      expect(lines.slice(0, -1).every((line) => line.endsWith(" &&"))).toBe(true);
    }
  });
});

describe("v3.0.0 release notes", () => {
  it("link only to files and headings that exist", () => {
    const links = [
      ...notes.matchAll(
        /github\.com\/joe-cole1\/rsvp-to-me\/blob\/v3\.0\.0\/([^)#\s]+)(?:#([^)\s]+))?/g
      ),
    ];
    expect(links.length).toBeGreaterThan(10);
    for (const [, path, anchor] of links) {
      expect(existsSync(path), path).toBe(true);
      if (anchor) expect.soft(headings(read(path)), `${path}#${anchor}`).toContain(anchor);
    }
  });

  it("start with what an administrator must do, in an order that works", () => {
    const order = [
      "## Before you upgrade",
      "Copy your v2.2.1 Compose file",
      "`OPEN_REGISTRATION` in `.env`",
      "Stop the app and back up",
      "Put the v3 [`docker-compose.release.yml`]",
      "scripts/check-v3-readiness.cjs",
      "up -d --remove-orphans",
      "## Breaking changes",
      "## Major new features",
      "## Fixes",
    ].map((text) => notes.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("don't announce sign-in services that were held back", () => {
    expect(notes).not.toMatch(/whatsapp|openid|oidc/i);
  });
});
