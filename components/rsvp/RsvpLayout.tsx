import type { CSSProperties, ReactNode } from "react";
import { EventAtmosphere } from "@/components/event/EventAtmosphere";
import type { EffectConfig } from "@/lib/effects";
import type { ResolvedTheme } from "@/lib/theme";

const basePageStyle = (t: ResolvedTheme): CSSProperties => ({
  minHeight: "100vh",
  background: t.pageBg,
  color: t.textPrimary,
  fontFamily: "inherit",
  position: "relative",
  overflowX: "hidden",
});

/** Leaves room at the bottom for RsvpFooter. */
export const rsvpPageStyle = (t: ResolvedTheme): CSSProperties => ({
  ...basePageStyle(t),
  paddingBottom: "80px",
});

const columnStyle: CSSProperties = {
  maxWidth: "600px",
  margin: "0 auto",
  position: "relative",
  zIndex: 1,
};

export function RsvpHeader({ children }: { children: ReactNode }) {
  return <div style={{ ...columnStyle, padding: "70px 20px 0" }}>{children}</div>;
}

export function RsvpBody({ children }: { children: ReactNode }) {
  return <div style={{ ...columnStyle, padding: "24px 20px 0" }}>{children}</div>;
}

/** The action bar that stays at the bottom of both steps. */
export function RsvpFooter({ theme: t, children }: { theme: ResolvedTheme; children: ReactNode }) {
  return (
    <div
      style={{
        position: "fixed",
        bottom: 0,
        left: 0,
        right: 0,
        background: t.pageBg,
        borderTop: `1px solid ${t.cardBorder}`,
        padding: "14px 20px",
        display: "flex",
        gap: "10px",
        justifyContent: "flex-end",
        zIndex: 50,
      }}
    >
      {children}
    </div>
  );
}

/** A single centered panel, for the screens that end the flow. */
export function RsvpCenteredPage({
  theme: t,
  effect,
  panelStyle,
  children,
}: {
  theme: ResolvedTheme;
  effect: EffectConfig | null;
  panelStyle: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        ...basePageStyle(t),
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "77px 24px 24px",
      }}
    >
      <EventAtmosphere theme={t} effect={effect} />
      <div style={{ width: "100%", position: "relative", zIndex: 1, ...panelStyle }}>
        {children}
      </div>
    </div>
  );
}
