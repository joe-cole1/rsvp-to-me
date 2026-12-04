// #962: the proxy alone names the event a page request is for, so the event's
// language applies there and nowhere a client merely claims it.
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import {
  decodeEventSlugHeader,
  EVENT_SLUG_HEADER,
  eventSlugFromPathname,
} from "@/i18n/event-slug-header";

function forwarded(pathname: string, headers?: Record<string, string>) {
  const response = proxy(new NextRequest(`http://localhost:3000${pathname}`, { headers }));
  const overridden = (response.headers.get("x-middleware-override-headers") ?? "").split(",");
  return {
    // Next forwards exactly the listed headers; anything else is removed.
    listed: overridden.includes(EVENT_SLUG_HEADER),
    value: response.headers.get(`x-middleware-request-${EVENT_SLUG_HEADER}`),
  };
}

describe("event slug header (#962)", () => {
  it.each([
    ["/e/summer-party", "summer-party"],
    ["/e/summer-party/", "summer-party"],
    ["/e/summer-party/settings", "summer-party"],
    ["/e/summer-party/opengraph-image", "summer-party"],
    ["/e/f%C3%AAte", "f%C3%AAte"],
  ])("names the event for %s", (pathname, slug) => {
    expect(eventSlugFromPathname(pathname)).toBe(slug);
  });

  it.each(["/", "/e", "/e/", "/dashboard", "/events/party", "/help/e/party", "/e//x"])(
    "names no event for %s",
    (pathname) => {
      expect(eventSlugFromPathname(pathname)).toBeNull();
    }
  );

  it("names no event for an implausibly long segment", () => {
    expect(eventSlugFromPathname(`/e/${"a".repeat(257)}`)).toBeNull();
    expect(eventSlugFromPathname(`/e/${"a".repeat(256)}`)).toBe("a".repeat(256));
  });

  it("decodes only well-formed single-segment values", () => {
    expect(decodeEventSlugHeader("f%C3%AAte")).toBe("fête");
    expect(decodeEventSlugHeader("party")).toBe("party");
    expect(decodeEventSlugHeader("%E0%A4%A")).toBeNull();
    expect(decodeEventSlugHeader("a%2Fb")).toBeNull();
    expect(decodeEventSlugHeader("")).toBeNull();
    expect(decodeEventSlugHeader(null)).toBeNull();
    expect(decodeEventSlugHeader("a".repeat(257))).toBeNull();
  });

  it("forwards the event the proxy derives from the path", () => {
    expect(forwarded("/e/summer-party/rsvp")).toEqual({ listed: true, value: "summer-party" });
  });

  it("replaces a client-supplied value on an event page", () => {
    expect(forwarded("/e/summer-party", { [EVENT_SLUG_HEADER]: "private-event" })).toEqual({
      listed: true,
      value: "summer-party",
    });
  });

  it("strips a client-supplied value everywhere else", () => {
    expect(forwarded("/dashboard", { [EVENT_SLUG_HEADER]: "private-event" })).toEqual({
      listed: false,
      value: null,
    });
  });
});
