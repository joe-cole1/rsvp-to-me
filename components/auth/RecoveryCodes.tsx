"use client";

import { useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { confirmRecoveryCodes, createRecoveryCodes } from "@/app/actions/recovery-codes";
import { Section } from "@/components/event/settings-page/ui";
import { InlineAlert } from "@/components/ui/Feedback";
import { Button } from "@/components/ui/Button";
import { Check } from "@/components/ui/Field";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import type { SavedCodeStatus } from "@/lib/recovery/saved-codes";
import IdentityCheck from "./IdentityCheck";

export type RecoveryCodesView = Pick<SavedCodeStatus, "remaining" | "total" | "createdAt">;

const row = { display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" } as const;
const hint = { margin: 0, fontSize: 13, lineHeight: "19px", color: theme.textSecondary } as const;

// Codes live only in this component's state: never in the URL, storage or a
// second server response.
export function RecoveryCodes({ status }: { status: RecoveryCodesView }) {
  const t = useTranslations("Ui.RecoveryCodes");
  const common = useTranslations("Ui.Common");
  const format = useFormatter();
  const section = useRef<HTMLElement>(null);
  const [view, setView] = useState(status);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [set, setSet] = useState<{ setId: string; codes: string[] }>();
  const [saved, setSaved] = useState(false);
  // No clear answer to a confirmation: the codes shown may already be the active ones.
  const [unsure, setUnsure] = useState(false);
  const [note, setNote] = useState<"copied" | "done">();
  const [error, setError] = useState<"copyFailed" | "failed" | "confirmFailed">();

  // Profile streams in after navigation, when the browser has already given up
  // on the fragment in the link from Admin → Overview.
  useEffect(() => {
    if (window.location.hash === "#recovery-codes") section.current?.scrollIntoView();
  }, []);

  function reset() {
    setSet(undefined);
    setSaved(false);
    setUnsure(false);
    setNote(undefined);
    setError(undefined);
  }
  async function create() {
    reset();
    setChecking(false);
    setBusy(true);
    try {
      const result = await createRecoveryCodes();
      if (result.state === "codes") setSet({ setId: result.setId, codes: result.codes });
      else if (result.state === "identity") setChecking(true);
      else setError("failed");
    } catch {
      setError("failed");
    }
    setBusy(false);
  }
  async function activate() {
    if (!set || !saved) return;
    setBusy(true);
    let state: Awaited<ReturnType<typeof confirmRecoveryCodes>>["state"] = "error";
    try {
      ({ state } = await confirmRecoveryCodes(set.setId));
    } catch {
      // The response was lost, not necessarily the confirmation.
    }
    reset();
    if (state === "done") {
      setView({ ...view, remaining: set.codes.length, createdAt: new Date() });
      setNote("done");
    } else if (state === "invalid") setError("confirmFailed");
    else {
      // Keep the codes on screen so that a retry can settle it.
      setSet(set);
      setSaved(true);
      setUnsure(true);
    }
    setBusy(false);
  }
  async function copy() {
    if (!set) return;
    setNote(undefined);
    setError(undefined);
    try {
      await navigator.clipboard.writeText(set.codes.join("\n"));
      setNote("copied");
    } catch {
      setError("copyFailed");
    }
  }
  function download() {
    if (!set) return;
    const { host, origin } = window.location;
    const text = [
      t("fileTitle", { site: host }),
      t("fileUse", { url: origin + "/auth/recover" }),
      t("protect"),
      "",
      ...set.codes,
      "",
    ].join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "rsvp-to-me-recovery-codes.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <section
      ref={section}
      id="recovery-codes"
      aria-label={t("title")}
      style={{ scrollMarginTop: 80 }}
    >
      <Section title={t("title")} t={theme}>
        <div style={{ display: "grid", gap: 14 }}>
          <p style={hint}>{t("hint")}</p>
          {set ? (
            <>
              <InlineAlert theme={theme} tone="warning" style={{ marginBottom: 0 }}>
                <strong>{t("once")}</strong>
                <div>{t("protect")}</div>
              </InlineAlert>
              <ol
                aria-label={t("list")}
                style={{
                  margin: 0,
                  listStyle: "decimal",
                  padding: "12px 12px 12px 36px",
                  display: "grid",
                  gap: 8,
                  background: theme.inputBg,
                  color: theme.inputText,
                  borderRadius: 10,
                }}
              >
                {set.codes.map((code) => (
                  <li key={code}>
                    <code dir="ltr" style={{ overflowWrap: "anywhere" }}>
                      {code}
                    </code>
                  </li>
                ))}
              </ol>
              <div style={row}>
                <Button type="button" theme={theme} disabled={busy} onClick={() => void copy()}>
                  {t("copy")}
                </Button>
                <Button type="button" theme={theme} disabled={busy} onClick={download}>
                  {t("download")}
                </Button>
              </div>
              <label style={{ ...row, flexWrap: "nowrap", fontSize: 14, color: theme.textPrimary }}>
                <Check
                  theme={theme}
                  checked={saved}
                  disabled={busy}
                  onChange={(e) => setSaved(e.target.checked)}
                />
                {t("saved")}
              </label>
              {view.remaining > 0 && !unsure && <p style={hint}>{t("keep")}</p>}
              {unsure && (
                <InlineAlert theme={theme} style={{ marginBottom: 0 }}>
                  {t("unsure")}
                </InlineAlert>
              )}
              <div style={row}>
                <Button
                  type="button"
                  theme={theme}
                  variant="primary"
                  disabled={busy || !saved}
                  onClick={() => void activate()}
                >
                  {t("confirm")}
                </Button>
                {!unsure && (
                  <Button
                    type="button"
                    theme={theme}
                    variant="link"
                    disabled={busy}
                    onClick={reset}
                  >
                    {common("cancel")}
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <p style={{ margin: 0, fontSize: 14, color: theme.textPrimary }}>
                {view.remaining > 0 && view.createdAt
                  ? t("remaining", {
                      remaining: view.remaining,
                      total: view.total,
                      date: format.dateTime(view.createdAt, { dateStyle: "medium" }),
                    })
                  : t("none")}
              </p>
              {checking ? (
                <IdentityCheck
                  onSuccess={() => void create()}
                  onCancel={() => setChecking(false)}
                />
              ) : (
                <div style={row}>
                  <Button type="button" theme={theme} disabled={busy} onClick={() => void create()}>
                    {t(view.remaining > 0 ? "replace" : "create")}
                  </Button>
                </div>
              )}
            </>
          )}
          <div role="status" style={{ fontSize: 14, color: theme.textPrimary }}>
            {note && t(note)}
          </div>
          {error && (
            <InlineAlert theme={theme} style={{ marginBottom: 0 }}>
              {t(error)}
            </InlineAlert>
          )}
        </div>
      </Section>
    </section>
  );
}
