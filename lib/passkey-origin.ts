import "server-only";
import { isIP } from "node:net";

type Settings = Record<string, string>;

export function appOrigin() {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))
    return null;
  return url;
}

export function passkeyOrigin(map: Settings) {
  const url = appOrigin();
  if (
    map.passkeys_enabled === "false" ||
    !url ||
    isIP(url.hostname) ||
    url.hostname.startsWith("[") ||
    url.hostname.endsWith(".") ||
    (!url.hostname.includes(".") && url.hostname !== "localhost")
  )
    return null;
  return { origin: url.origin, rpID: url.hostname };
}

export function publicMethods(map: Settings) {
  return { passkeys: !!passkeyOrigin(map) };
}

export type SignInOptions = ReturnType<typeof publicMethods>;
