import type { CSSProperties, ReactNode } from "react";
import type { ResolvedTheme, StatusKind } from "@/lib/theme";

/** A status line next to the control that caused it. Errors are `role="alert"`. */
export function InlineAlert({
  theme,
  tone = "error",
  children,
  style,
}: {
  theme: ResolvedTheme;
  tone?: StatusKind;
  children: ReactNode;
  style?: CSSProperties;
}) {
  const s = theme.status[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      style={{
        backgroundColor: s.bg,
        border: `1px solid ${s.border}`,
        borderRadius: "10px",
        padding: "10px 14px",
        marginBottom: "16px",
        color: s.text,
        fontSize: "13px",
        lineHeight: "19px",
        ...style,
      }}
    >
      {children}
    </div>
  );
}
