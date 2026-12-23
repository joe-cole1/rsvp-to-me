"use client";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { changeSignInSettings, loadSignInSettings } from "@/app/actions/signin-settings";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Toggle } from "@/components/ui/Toggle";
import { InlineAlert } from "@/components/ui/Feedback";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useSignInImpact } from "./useSignInImpact";

type View = Awaited<ReturnType<typeof loadSignInSettings>>;
const panel = { ...appCardStyle, padding: 24, display: "grid", gap: 16, minWidth: 0 };

function useSave(saved: (view: View) => void) {
  const t = useTranslations("Ui.ProviderSettings");
  const impactOf = useSignInImpact();
  const common = useTranslations("Ui.Common");
  const { confirm, dialog } = useConfirm(theme);
  const [busy, start] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string }>();
  function run(data: object, version: string) {
    setNotice(undefined);
    start(async () => {
      try {
        let result = await changeSignInSettings(data, version);
        if (result.state === "preview") {
          const { refusal, message } = impactOf(result);
          if (refusal) return setNotice({ ok: false, text: refusal });
          if (
            !(await confirm({
              title: t("confirm"),
              message,
              confirmLabel: common("save"),
              tone: "primary",
            }))
          )
            return;
          result = await changeSignInSettings(data, version, result.token);
        }
        if (result.state === "saved") {
          saved(result.settings);
          setNotice({ ok: true, text: t("saved") });
        } else {
          setNotice({ ok: false, text: result.state === "invalid" ? t("invalid") : t("stale") });
        }
      } catch {
        setNotice({ ok: false, text: t("invalid") });
      }
    });
  }
  return {
    run,
    busy,
    feedback: (
      <>
        {dialog}
        {notice && (
          <InlineAlert theme={theme} tone={notice.ok ? "success" : "error"}>
            {notice.text}
          </InlineAlert>
        )}
      </>
    ),
  };
}

export function SignInSettingsTab() {
  const t = useTranslations("Ui.ProviderSettings");
  const [view, setView] = useState<View | null>();
  const { run, busy, feedback } = useSave(setView);
  useEffect(() => {
    let live = true;
    void loadSignInSettings().then(
      (data) => {
        if (live) setView(data);
      },
      () => {
        if (live) setView(null);
      }
    );
    return () => {
      live = false;
    };
  }, []);
  if (view === undefined) return <p role="status">{t("loading")}</p>;
  if (!view) return <InlineAlert theme={theme}>{t("invalid")}</InlineAlert>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={panel}>
        <Toggle
          theme={theme}
          label={t("passkeys")}
          description={view.rpID ? t("domain", { domain: view.rpID }) : t("origin")}
          value={view.passkeys}
          disabled={busy || !view.rpID}
          onChange={(enabled) => run({ id: "passkey", enabled }, view.version)}
        />
        {feedback}
      </div>
    </div>
  );
}
