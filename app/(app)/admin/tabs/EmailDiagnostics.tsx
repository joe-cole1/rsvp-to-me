"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { getEmailDiagnosticsAction, verifySavedSmtpAction } from "@/app/actions/admin";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import type { EmailDiagnosticHistory } from "@/lib/delivery-diagnostics";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";

export function SmtpHandshake({ disabled }: { disabled: boolean }) {
  const t = useTranslations("Ui.Admin.EmailDiagnostics");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<
    Awaited<ReturnType<typeof verifySavedSmtpAction>> | "error"
  >();

  async function verify() {
    setBusy(true);
    setResult(undefined);
    try {
      setResult(await verifySavedSmtpAction());
    } catch {
      setResult("error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: "8px", justifyItems: "start" }}>
      <Button
        theme={T}
        variant="secondary"
        type="button"
        disabled={disabled || busy}
        onClick={verify}
      >
        {t(busy ? "verifying" : "verify")}
      </Button>
      <span style={{ color: T.textSecondary, fontSize: "13px" }}>{t("verifyHint")}</span>
      {result && (
        <InlineAlert
          theme={T}
          tone={result === "verified" ? "success" : "error"}
          style={{ marginBottom: 0 }}
        >
          {t(`handshake.${result}`)}
        </InlineAlert>
      )}
    </div>
  );
}

const columns = ["time", "provider", "category", "outcome", "duration"] as const;

export function EmailDiagnostics() {
  const t = useTranslations("Ui.Admin.EmailDiagnostics");
  const format = useFormatter();
  const [history, setHistory] = useState<EmailDiagnosticHistory | null>(null);
  const [request, setRequest] = useState(0);

  useEffect(() => {
    let active = true;
    getEmailDiagnosticsAction()
      .then((data) => {
        if (active) setHistory(data);
      })
      .catch(() => {
        if (active) setHistory({ available: false });
      });
    return () => {
      active = false;
    };
  }, [request]);

  return (
    <div style={{ ...appCardStyle, padding: "20px", display: "grid", gap: "12px" }}>
      <div style={{ justifySelf: "start" }}>
        <Button
          theme={T}
          variant="secondary"
          size="sm"
          type="button"
          disabled={history === null}
          onClick={() => {
            setHistory(null);
            setRequest((number) => number + 1);
          }}
        >
          {t("refresh")}
        </Button>
      </div>
      {history === null ? (
        <p role="status" style={{ color: T.textSecondary }}>
          {t("loading")}
        </p>
      ) : !history.available ? (
        <InlineAlert theme={T} style={{ marginBottom: 0 }}>
          {t("unavailable")}
        </InlineAlert>
      ) : !history.entries.length ? (
        <p role="status" style={{ color: T.textSecondary }}>
          {t("empty")}
        </p>
      ) : (
        <div className="rsvp-table-wrap">
          <table
            className="rsvp-table"
            aria-label={t("title")}
            style={
              {
                "--rsvp-table-rule": APP_SHELL.navBorder,
                "--rsvp-table-label": T.textSecondary,
              } as CSSProperties
            }
          >
            <thead>
              <tr>
                {columns.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className={column === "duration" ? "rsvp-table-end" : undefined}
                  >
                    {t(`columns.${column}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history.entries.map((entry) => {
                const date = new Date(entry.at);
                return (
                  <tr key={entry.id}>
                    <td data-label={t("columns.time")}>
                      <time dateTime={date.toISOString()}>
                        {format.dateTime(date, { dateStyle: "short", timeStyle: "medium" })}
                      </time>
                    </td>
                    <td data-label={t("columns.provider")}>{t(`providers.${entry.provider}`)}</td>
                    <td data-label={t("columns.category")}>{t(`categories.${entry.category}`)}</td>
                    <td data-label={t("columns.outcome")}>
                      <div>
                        {t(`outcomes.${entry.outcome}`)}
                        {entry.reason && (
                          <div style={{ color: T.textSecondary, fontSize: "12px" }}>
                            {t(`reasons.${entry.reason}`)}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="rsvp-table-end" data-label={t("columns.duration")}>
                      {format.number(entry.elapsedMs, { style: "unit", unit: "millisecond" })}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
