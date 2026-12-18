import type { ResolvedTheme } from "@/lib/theme";

/** Contacts grouped by channel: one row per address, or an empty line. */
export function ContactGroup({
  theme,
  label,
  children,
}: {
  theme: ResolvedTheme;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ marginBottom: "16px" }}>
      <div
        style={{
          fontSize: "12px",
          fontWeight: 700,
          letterSpacing: "0.02em",
          color: theme.textSecondary,
          marginBottom: "4px",
        }}
      >
        {label}
      </div>
      <ul
        style={{
          listStyle: "none",
          margin: 0,
          padding: 0,
          borderTop: `1px solid ${theme.cardBorder}`,
        }}
      >
        {children}
      </ul>
    </div>
  );
}

export function ContactItem({
  theme,
  children,
  below,
}: {
  theme: ResolvedTheme;
  children: React.ReactNode;
  below?: React.ReactNode;
}) {
  return (
    <li style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
          minHeight: "52px",
          padding: "6px 0",
        }}
      >
        {children}
      </div>
      {below && <div style={{ display: "grid", gap: "12px", padding: "4px 0 16px" }}>{below}</div>}
    </li>
  );
}

export function Address({ theme, children }: { theme: ResolvedTheme; children: React.ReactNode }) {
  return (
    <span
      style={{
        flex: "1 1 auto",
        minWidth: 0,
        fontSize: "14px",
        color: theme.textPrimary,
        overflowWrap: "anywhere",
      }}
    >
      {children}
    </span>
  );
}
