"use client";

import { useState } from "react";
import { Building2, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { startOidc } from "@/app/actions/oidc";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import { APP_SHELL_THEME as T } from "@/lib/theme";
import type { publicMethods } from "@/lib/oidc-config";

export type SignInOptions = ReturnType<typeof publicMethods>;

// Google's multicolor mark retains the official brand palette in dark mode.
function GoogleMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 18 18" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path
        fill="#4285F4"
        d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.258h2.909c1.702-1.567 2.683-3.875 2.683-6.614Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.467-.806 5.957-2.181l-2.909-2.258c-.806.54-1.837.86-3.048.86-2.345 0-4.329-1.584-5.037-3.711H.956v2.332A9 9 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.963 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.281-1.71V4.958H.956A9 9 0 0 0 0 9c0 1.452.348 2.826.956 4.042l3.007-2.332Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.322 0 2.508.454 3.441 1.345L15.023 2.34C13.464.888 11.425 0 9 0A9 9 0 0 0 .956 4.958L3.963 7.29C4.67 5.163 6.655 3.58 9 3.58Z"
      />
    </svg>
  );
}

export function ProviderButtons({
  providers,
  redirect,
  purpose,
  disabled,
  showDivider,
}: {
  providers: SignInOptions["providers"];
  redirect?: string;
  purpose: "login" | "register";
  disabled: boolean;
  showDivider: boolean;
}) {
  const t = useTranslations("Ui.SignInOptions");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  if (!providers.length) return null;

  async function begin(provider: SignInOptions["providers"][number]["id"]) {
    setPending(true);
    setError(false);
    try {
      const result = await startOidc({ provider, purpose, redirect });
      if ("url" in result && result.url) {
        window.location.assign(result.url);
        return;
      }
    } catch {
      // Never render the provider response or error details.
    }
    setError(true);
    setPending(false);
  }

  const divider = purpose === "login" ? t("orSignInWith") : t("orRegisterWith");
  return (
    <div style={{ textAlign: "center", marginTop: showDivider ? 20 : 0 }}>
      {showDivider && (
        <p style={{ fontSize: 13, color: T.textSecondary, marginBottom: 12 }}>{divider}</p>
      )}
      <div style={{ display: "flex", justifyContent: "center", gap: 12, flexWrap: "wrap" }}>
        {providers.map(({ id, label }) => (
          <Button
            key={id}
            type="button"
            theme={T}
            aria-label={t("continueWith", { provider: label })}
            disabled={disabled || pending}
            onClick={() => begin(id)}
            style={{ flex: "1 1 96px", maxWidth: "100%", minWidth: 0 }}
          >
            {id === "google" ? (
              <GoogleMark />
            ) : id === "telegram" ? (
              <Send aria-hidden="true" size={20} style={{ flexShrink: 0 }} />
            ) : (
              <Building2 aria-hidden="true" size={20} style={{ flexShrink: 0 }} />
            )}
            <span aria-hidden="true" style={{ overflowWrap: "anywhere", paddingBlock: 6 }}>
              {label}
            </span>
          </Button>
        ))}
      </div>
      {error && <InlineAlert theme={T}>{t("providerError")}</InlineAlert>}
    </div>
  );
}
