import { describe, expect, it } from "vitest";
import {
  WHATSAPP_OPERATIONS,
  WHATSAPP_TEMPLATE_KEYS,
  WHATSAPP_TEMPLATE_LANGUAGES,
  buildWhatsAppTemplateUrl,
  getWhatsAppTemplateName,
  hasConfiguredWhatsAppTemplates,
  isValidWhatsAppTemplateName,
  renderWhatsAppTemplateParams,
  resolveWhatsAppTemplateLanguage,
  sanitizeWhatsAppParam,
} from "@/lib/apprise/whatsapp";

const GATEWAY = "whatsapp://EAA1234567890abcdefghij@123456789012345";

describe("WhatsApp Meta utility templates", () => {
  it("validates template names and sanitizes body parameters", () => {
    expect(WHATSAPP_OPERATIONS).toEqual([
      "invitation",
      "confirmation",
      "approval",
      "updates",
      "reminders",
      "host_alerts",
    ]);
    expect(Object.keys(WHATSAPP_TEMPLATE_KEYS)).toEqual([...WHATSAPP_OPERATIONS, "test"]);
    expect(isValidWhatsAppTemplateName("rsvp_confirmation_v1")).toBe(true);
    expect(isValidWhatsAppTemplateName("Bad-Name")).toBe(false);
    expect(isValidWhatsAppTemplateName("   ")).toBe(false);

    expect(sanitizeWhatsAppParam("  Hello\r\n\tworld   !  ")).toBe("Hello world !");
    expect(sanitizeWhatsAppParam("\n\t", 100, "Fallback")).toBe("Fallback");
    expect(sanitizeWhatsAppParam("A".repeat(300), 160)).toHaveLength(160);
  });

  it("resolves recipient locale vs fixed language fallback", () => {
    expect(WHATSAPP_TEMPLATE_LANGUAGES).toEqual(["en_US", "de_DE", "es_ES", "nl_NL"]);
    expect(resolveWhatsAppTemplateLanguage({}, "de-DE")).toBe("de_DE");
    expect(resolveWhatsAppTemplateLanguage({}, "es-ES")).toBe("es_ES");
    expect(resolveWhatsAppTemplateLanguage({}, "nl-NL")).toBe("nl_NL");
    expect(
      resolveWhatsAppTemplateLanguage({ whatsapp_template_lang_mode: "recipient" }, "en-US")
    ).toBe("en_US");
    expect(
      resolveWhatsAppTemplateLanguage(
        { whatsapp_template_lang_mode: "fixed", whatsapp_template_lang: "nl_NL" },
        "de-DE"
      )
    ).toBe("nl_NL");
    expect(
      resolveWhatsAppTemplateLanguage(
        { whatsapp_template_lang_mode: "fixed", whatsapp_template_lang: "invalid" },
        "de-DE"
      )
    ).toBe("en_US");
  });

  it("requires explicit template names for operations while defaulting test to hello_world", () => {
    expect(getWhatsAppTemplateName({}, "confirmation")).toBeNull();
    expect(
      getWhatsAppTemplateName({ whatsapp_template_confirmation: "BadName" }, "confirmation")
    ).toBeNull();
    expect(
      getWhatsAppTemplateName({ whatsapp_template_confirmation: "rsvp_confirm" }, "confirmation")
    ).toBe("rsvp_confirm");
    expect(getWhatsAppTemplateName({}, "test")).toBe("hello_world");
    expect(getWhatsAppTemplateName({ whatsapp_template_test: "custom_ping" }, "test")).toBe(
      "custom_ping"
    );

    expect(hasConfiguredWhatsAppTemplates({})).toBe(false);
    expect(hasConfiguredWhatsAppTemplates({ whatsapp_template_confirmation: "rsvp_confirm" })).toBe(
      true
    );
    expect(
      hasConfiguredWhatsAppTemplates({
        whatsapp_enabled: "false",
        whatsapp_template_confirmation: "rsvp_confirm",
      })
    ).toBe(false);
    expect(
      hasConfiguredWhatsAppTemplates(
        { whatsapp_template_confirmation: "rsvp_confirm" },
        { hostAlerts: true }
      )
    ).toBe(false);
    expect(
      hasConfiguredWhatsAppTemplates(
        { whatsapp_template_host_alerts: "rsvp_host" },
        { hostAlerts: true }
      )
    ).toBe(true);
    expect(hasConfiguredWhatsAppTemplates({ whatsapp_template_host_alerts: "rsvp_host" })).toBe(
      false
    );
    expect(
      hasConfiguredWhatsAppTemplates(
        { whatsapp_template_host_alerts: "rsvp_host" },
        { includeHostAlerts: true }
      )
    ).toBe(true);
  });

  it("builds valid 0-param and parameterized Apprise WhatsApp template URLs and rejects unsafe inputs", () => {
    const testUrl = buildWhatsAppTemplateUrl({
      gatewayRaw: GATEWAY,
      to: "+15551234567",
      templateName: "hello_world",
      language: "en_US",
      params: [],
    });
    expect(testUrl).toBe(
      "whatsapp://hello_world:EAA1234567890abcdefghij@123456789012345/+15551234567?lang=en_US"
    );

    const inviteUrl = buildWhatsAppTemplateUrl({
      gatewayRaw: GATEWAY,
      to: "+4915123456789",
      templateName: "rsvp_invite",
      language: "de_DE",
      params: ["Ada\nLovelace", "Summer   Party", "Check dashboard"],
    });
    const [baseUrl, queryString] = inviteUrl.split("?");
    expect(baseUrl).toBe(
      "whatsapp://rsvp_invite:EAA1234567890abcdefghij@123456789012345/+4915123456789"
    );
    expect(queryString).not.toContain("+");
    expect(queryString).toContain("Summer%20Party");
    const searchParams = new URLSearchParams(queryString);
    expect(searchParams.get("lang")).toBe("de_DE");
    expect(searchParams.get(":1")).toBe("Ada Lovelace");
    expect(searchParams.get(":2")).toBe("Summer Party");
    expect(searchParams.get(":3")).toBe("Check dashboard");

    expect(() =>
      buildWhatsAppTemplateUrl({
        gatewayRaw: "https://example.test",
        to: "+15551234567",
        templateName: "rsvp_invite",
        language: "en_US",
        params: ["Ada"],
      })
    ).toThrow();
    expect(() =>
      buildWhatsAppTemplateUrl({
        gatewayRaw: GATEWAY,
        to: "15551234567",
        templateName: "rsvp_invite",
        language: "en_US",
        params: ["Ada"],
      })
    ).toThrow();
    expect(() =>
      buildWhatsAppTemplateUrl({
        gatewayRaw: GATEWAY,
        to: "+15551234567",
        templateName: "bad-template",
        language: "en_US",
        params: ["Ada"],
      })
    ).toThrow();
  });

  it("renders expected parameter tuples per WhatsApp operation without private RSVP URLs", async () => {
    for (const op of ["invitation", "confirmation", "approval"] as const) {
      const rendered = await renderWhatsAppTemplateParams(op, "en-US", {
        guestName: "Ada",
        eventTitle: "Rooftop Dinner",
      });
      expect(rendered.params).toHaveLength(3);
      expect(rendered.params[0]).toBe("Ada");
      expect(rendered.params[1]).toBe("Rooftop Dinner");
      expect(rendered.summaryBody).not.toContain("/rsvp");
    }

    const updateRendered = await renderWhatsAppTemplateParams("updates", "en-US", {
      eventTitle: "Rooftop Dinner",
      updateBody: "Bring a sweater!",
    });
    expect(updateRendered.params).toHaveLength(3);
    expect(updateRendered.params[0]).toBe("Rooftop Dinner");
    expect(updateRendered.params[1]).toBe("Bring a sweater!");

    const reminderRendered = await renderWhatsAppTemplateParams("reminders", "en-US", {
      eventTitle: "Rooftop Dinner",
    });
    expect(reminderRendered.params).toHaveLength(2);
    expect(reminderRendered.params[0]).toBe("Rooftop Dinner");

    const hostRendered = await renderWhatsAppTemplateParams("host_alerts", "en-US", {
      eventTitle: "Rooftop Dinner",
      rsvpStatusCounts: "Going: 3 · Maybe: 1 · No: 0",
    });
    expect(hostRendered.params).toHaveLength(3);
    expect(hostRendered.params[0]).toBe("Rooftop Dinner");
    expect(hostRendered.params[1]).toBe("Going: 3 · Maybe: 1 · No: 0");
  });
});
