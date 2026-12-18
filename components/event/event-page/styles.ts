import type { CSSProperties } from "react";
import type { ResolvedTheme } from "@/lib/theme";

// Shown to pending guests on the comment, poll, and potluck sections — they may view
// the event but cannot act until the host approves.
export function pendingNoticeStyle(t: ResolvedTheme): CSSProperties {
  return {
    marginBottom: "16px",
    padding: "10px 12px",
    borderRadius: "8px",
    background: "rgba(148,163,184,0.1)",
    border: "1px solid rgba(148,163,184,0.25)",
    fontSize: "12.5px",
    color: t.textMuted,
    lineHeight: 1.5,
  };
}

export function buildStyles(t: ResolvedTheme) {
  return {
    page: {
      minHeight: "100vh",
      background: t.pageBg,
      color: t.textPrimary,
      position: "relative" as const,
      overflowX: "hidden" as const,
      fontFamily: "inherit",
    },
    container: {
      position: "relative" as const,
      zIndex: 1,
      maxWidth: "600px",
      margin: "0 auto",
      padding: "96px 16px 160px",
    },
  };
}
