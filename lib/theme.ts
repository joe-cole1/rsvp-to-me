import { getHeadingFontValue } from "@/lib/fonts";
import {
  colorsIn,
  composite,
  ensureContrast,
  minContrast,
  parseColor,
  sampleBetween,
  type Rgba,
} from "@/lib/theme-contrast";

export type BaseTheme = "DARK" | "SOFT" | "BOLD";

// Single source of truth for the app shell (non-event pages: dashboard, auth, home)
export const APP_SHELL = {
  pageBg: "linear-gradient(135deg, #0a0a0f 0%, #13091f 40%, #0d1117 100%)",
  accent: "#a855f7",
  accentSecondary: "#ec4899",
  textPrimary: "#ffffff",
  textSecondary: "rgba(255,255,255,0.5)",
  textMuted: "rgba(255,255,255,0.4)",
  textTertiary: "rgba(255,255,255,0.3)",
  navBorder: "rgba(255,255,255,0.08)",
  cardBg: "rgba(255,255,255,0.04)",
  cardBg2: "rgba(255,255,255,0.06)",
  cardBorder: "rgba(255,255,255,0.08)",
  cardRadius: "20px",
  itemRadius: "16px",
  authCardRadius: "24px",
  inputBg: "rgba(255,255,255,0.06)",
  inputBorder: "rgba(255,255,255,0.1)",
  inputRadius: "12px",
  btnRadius: "14px",
  /**
   * The solid surface of app chrome over event pages: the global header, the settings bar,
   * the host bar and its dialogs and sheets. One dark surface on every theme (#812).
   */
  chromeSurface: "rgba(15,15,20,0.98)",
  /** The dimmed backdrop behind a modal dialog or sheet. */
  chromeBackdrop: "rgba(0,0,0,0.65)",
  /** The shadow under floating chrome (the host bar), so it stands off light pages too. */
  chromeShadow: "0 8px 32px rgba(0,0,0,0.4)",
} as const;

/**
 * Controls and labels laid on a photo (a cover image, an event card): dark glass with white
 * text, the same on every theme because the photo, not the theme, is underneath.
 */
export const PHOTO_OVERLAY = {
  background: "rgba(0,0,0,0.55)",
  border: "rgba(255,255,255,0.2)",
  text: "#ffffff",
} as const;

export const BASE_THEMES: {
  id: BaseTheme;
  label: string;
  preview: string;
  defaultGradientFrom: string;
  defaultGradientTo: string;
  defaultAccent: string;
}[] = [
  {
    id: "DARK",
    label: "Dark & Moody",
    preview: "linear-gradient(135deg, #0a0a0f, #13091f)",
    defaultGradientFrom: "#7c3aed",
    defaultGradientTo: "#1e40af",
    defaultAccent: "#a855f7",
  },
  {
    id: "SOFT",
    label: "Soft & Dreamy",
    preview: "linear-gradient(135deg, #fbcfe8, #e9d5ff)",
    defaultGradientFrom: "#fda4af",
    defaultGradientTo: "#ddd6fe",
    defaultAccent: "#ec4899",
  },
  {
    id: "BOLD",
    label: "Bold & Colorful",
    preview: "linear-gradient(135deg, #f97316, #ec4899)",
    defaultGradientFrom: "#f97316",
    defaultGradientTo: "#ec4899",
    defaultAccent: "#f97316",
  },
];

export { ACCENT_PRESETS, THEME_PRESETS, type ThemePreset } from "./theme-presets";

export type StatusKind = "success" | "warning" | "error" | "info";

/** One status role: text that reads on `bg` laid over the card, plus a border. */
interface StatusColors {
  text: string;
  bg: string;
  border: string;
}

export interface ResolvedTheme {
  // Raw inputs passed through so pickers can read them back
  gradientFrom: string;
  gradientTo: string;

  // Page background
  pageBg: string;
  pageDecoration: "dark-orbs" | "soft-blobs" | "bold-hero";
  pageDecorationBg1: string;
  pageDecorationBg2: string;

  // Typography on cards. All three reach 4.5:1 on the card at this theme's
  // card opacity, and textMuted is never stronger than textSecondary.
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  headingFont: string;

  // Text placed straight on the page ground (title, byline, date), chosen
  // against the ground's lightest and darkest points. On DARK and SOFT,
  // heroText reaches 3:1 and heroTextSecondary 4.5:1 there, heroTextMuted 3:1
  // (icons). On BOLD, light gradients use dark HERO_INK (when it fits) and
  // dark/mid-tone gradients keep white with heroTextShadow directly on the
  // bare gradient with no added background shade.
  heroText: string;
  heroTextSecondary: string;
  heroTextMuted: string;
  heroTextShadow?: string;

  // Accent
  accent: string;
  accentRgb: string;
  accentFg: string; // WCAG-computed text color on accent background
  accentText: string; // the accent as text: 4.5:1 on the card and on accentBg
  accentBg: string; // subtle accent background
  accentBorder: string;
  accentShadow: string;

  // Status lines and chips, per base theme
  status: Record<StatusKind, StatusColors>;

  // Cards
  cardBg: string;
  cardBgAlpha?: number; // 0–1 white-glass opacity (SOFT/BOLD); undefined for DARK (uses dark surface model)
  cardBorder: string;
  cardRadius: string;
  cardShadow: string;

  // Inputs
  inputBg: string;
  inputBorder: string;
  inputText: string;
  inputPlaceholder: string;

  // Guest pills
  pillBg: string;
  pillBorder: string;

  // Badges
  badgeBg: string;
  badgeText: string;

  // Buttons
  btnRadius: string;
  btnFontWeight: string;
  btnTransform: string;

  // Avatar gradient
  avatarGradient: string;

  // Optional seasonal decoration hint (e.g. "bats", "snowflakes", "hearts")
  decorationVariant?: string;
}

// ── WCAG helpers ──────────────────────────────────────────────────────────────

function getRelativeLuminance(hex: string): number {
  const h = hex.replace("#", "");
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const r = toLinear(parseInt(h.slice(0, 2), 16) / 255);
  const g = toLinear(parseInt(h.slice(2, 4), 16) / 255);
  const b = toLinear(parseInt(h.slice(4, 6), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function getReadableText(bg: string): "#ffffff" | "#0a0a0a" {
  const L = getRelativeLuminance(bg);
  const contrastWhite = 1.05 / (L + 0.05);
  const contrastBlack = (L + 0.05) / 0.05;
  return contrastWhite >= contrastBlack ? "#ffffff" : "#0a0a0a";
}

// ── Color conversion helpers (shared with lib/email-theme.ts) ────────────────

function hex2rgb(hex: string) {
  const h = hex.replace("#", "");
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

export function hex2hsl(hex: string) {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let hVal = 0;
  let sVal = 0;
  const lVal = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    sVal = lVal > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        hVal = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        hVal = (b - r) / d + 2;
        break;
      case b:
        hVal = (r - g) / d + 4;
        break;
    }
    hVal /= 6;
  }
  return {
    h: Math.round(hVal * 360),
    s: Math.round(sVal * 100),
    l: Math.round(lVal * 100),
  };
}

// ── resolveTheme ──────────────────────────────────────────────────────────────

/**
 * Default card opacity per base vibe. Single source of truth for every UI
 * fallback (theme builder state, preset application, admin preset modal) and
 * for resolveTheme() itself. Accepts null/undefined and mirrors the historic
 * behavior of treating an unknown base as BOLD (0.8).
 */
export function getDefaultCardOpacity(base: BaseTheme | null | undefined): number {
  return base === "DARK" ? 0.5 : base === "SOFT" ? 0.85 : 0.8;
}

/**
 * The lowest card opacity hosts and admins can pick. Text colors are derived
 * from the actual opacity, so they stay readable down to this value.
 */
export const MIN_CARD_OPACITY = 0.4;

/** Fields resolveTheme() derives for readability after building the base look. */
type DerivedField =
  "heroText" | "heroTextSecondary" | "heroTextMuted" | "heroTextShadow" | "accentText" | "status";

/** The base look; its text colors are starting points that readableText() may adjust. */
type ThemeDraft = Omit<ResolvedTheme, DerivedField>;

const AA_TEXT = 4.5;
const AA_LARGE = 3;

// Status inks per surface family. DARK keeps the app shell's colors; SOFT and
// BOLD start from darker inks that suit white glass cards.
const STATUS_INKS: Record<
  "dark" | "light",
  Record<StatusKind, { ink: string; rgb: string; bgAlpha: number }>
> = {
  dark: {
    success: { ink: "#4ade80", rgb: "34,197,94", bgAlpha: 0.12 },
    warning: { ink: "#fbbf24", rgb: "245,158,11", bgAlpha: 0.12 },
    error: { ink: "#fca5a5", rgb: "239,68,68", bgAlpha: 0.15 },
    info: { ink: "#c084fc", rgb: "168,85,247", bgAlpha: 0.1 },
  },
  light: {
    success: { ink: "#15803d", rgb: "22,163,74", bgAlpha: 0.1 },
    warning: { ink: "#b45309", rgb: "217,119,6", bgAlpha: 0.1 },
    error: { ink: "#b91c1c", rgb: "220,38,38", bgAlpha: 0.1 },
    info: { ink: "#7e22ce", rgb: "147,51,234", bgAlpha: 0.1 },
  },
};

// BOLD hero on a light gradient: the stone inks SOFT uses for its text.
// Exported so resolveEmailTheme() picks from the same inks.
export const HERO_INK = { text: "#1c1917", secondary: "#44403c", muted: "#57534e" };
export const HERO_WHITE_SHADOW = "0 1px 4px rgba(0,0,0,0.3)";
const BOLD_LIGHT_GRADIENT_WHITE_CUTOFF = 2;

/**
 * The page-ground colors text can land on: for BOLD, samples along the
 * full-page gradient; for DARK and SOFT, each page stop alone and under the
 * centers of the orbs or blobs, where the ground is lightest or darkest.
 */
function pageGrounds(d: ThemeDraft): Rgba[] {
  if (d.pageDecoration === "bold-hero") {
    const [from, to] = colorsIn(d.pageDecorationBg1);
    return sampleBetween(from, to ?? from);
  }
  const glow1 = colorsIn(d.pageDecorationBg1)[0];
  const glow2 = colorsIn(d.pageDecorationBg2)[0];
  return colorsIn(d.pageBg).flatMap((p) => [
    p,
    composite(glow1, p),
    composite(glow2, p),
    composite(glow1, composite(glow2, p)),
  ]);
}

/** `css` (an rgba() or hsla() resolveTheme() built) with its alpha replaced. */
function withAlpha(css: string, alpha: number): string {
  return css.replace(/,\s*[\d.]+\)$/, `,${alpha})`);
}

/** The most see-through white (of a few steps) that still reaches `ratio`. */
function whiteFor(surfaces: Rgba[], ratio: number): string {
  for (const a of [0.75, 0.85]) {
    const c = `rgba(255,255,255,${a})`;
    if (minContrast(c, surfaces) >= ratio) return c;
  }
  return "#ffffff";
}

function boldHero(
  grounds: Rgba[]
): Pick<ResolvedTheme, "heroText" | "heroTextSecondary" | "heroTextMuted" | "heroTextShadow"> {
  const white = "#ffffff";
  if (minContrast(white, grounds) < BOLD_LIGHT_GRADIENT_WHITE_CUTOFF) {
    // The byline ink may darken (same hue) to reach 4.5:1 on light gradients.
    const inkSecondary = ensureContrast(HERO_INK.secondary, grounds, AA_TEXT);
    const inkFits =
      minContrast(HERO_INK.text, grounds) >= AA_LARGE &&
      minContrast(inkSecondary, grounds) >= AA_TEXT;
    if (inkFits) {
      return {
        heroText: HERO_INK.text,
        heroTextSecondary: inkSecondary,
        heroTextMuted: ensureContrast(HERO_INK.muted, grounds, AA_LARGE),
      };
    }
  }
  return {
    heroText: white,
    heroTextSecondary: white,
    heroTextMuted: whiteFor(grounds, AA_LARGE),
    heroTextShadow: HERO_WHITE_SHADOW,
  };
}

/**
 * Derives every text color from the event's own colors so it reads on the
 * surface it sits on: cards composited over the page ground at this theme's
 * card opacity, inputs and washes over those cards, and the ground itself for
 * hero text. Fills and the look are left alone; only text colors move, and
 * only in lightness.
 */
function readableText(d: ThemeDraft, base: BaseTheme): ResolvedTheme {
  const grounds = pageGrounds(d);
  const cardsFor = (css: string) => {
    const card = parseColor(css);
    return grounds.map((g) => composite(card, g));
  };
  let cardBg = d.cardBg;
  let cardBgAlpha = d.cardBgAlpha;
  let cards = cardsFor(cardBg);
  // A see-through card over a ground that spans mid-tones (only extreme custom
  // colors) can leave no ink that reads everywhere. Then, and only then, raise
  // this theme's card opacity just far enough. Built-in presets never need it.
  while (
    cardBgAlpha !== undefined &&
    cardBgAlpha < 1 &&
    Math.max(minContrast("#000000", cards), minContrast("#ffffff", cards)) < AA_TEXT
  ) {
    cardBgAlpha = Math.min(1, Math.round((cardBgAlpha + 0.05) * 100) / 100);
    cardBg = withAlpha(d.cardBg, cardBgAlpha);
    cards = cardsFor(cardBg);
  }
  const over = (css: string) => {
    const layer = parseColor(css);
    return cards.map((c) => composite(layer, c));
  };

  const textPrimary = ensureContrast(d.textPrimary, cards, AA_TEXT);
  const textSecondary = ensureContrast(d.textSecondary, cards, AA_TEXT);
  const muted = ensureContrast(d.textMuted, cards, AA_TEXT);
  // Muted must never read stronger than secondary (it did on BOLD before).
  const textMuted =
    minContrast(muted, cards) > minContrast(textSecondary, cards) ? textSecondary : muted;

  const inks = STATUS_INKS[base === "DARK" ? "dark" : "light"];
  const status = Object.fromEntries(
    (Object.keys(inks) as StatusKind[]).map((kind) => {
      const { ink, rgb, bgAlpha } = inks[kind];
      const bg = `rgba(${rgb},${bgAlpha})`;
      return [
        kind,
        { text: ensureContrast(ink, over(bg), AA_TEXT), bg, border: `rgba(${rgb},0.3)` },
      ];
    })
  ) as Record<StatusKind, StatusColors>;

  const hero =
    base === "BOLD"
      ? boldHero(grounds)
      : {
          heroText: ensureContrast(textPrimary, grounds, AA_TEXT),
          heroTextSecondary: ensureContrast(d.textSecondary, grounds, AA_TEXT),
          heroTextMuted: ensureContrast(d.textMuted, grounds, AA_LARGE),
        };

  return {
    ...d,
    cardBg,
    cardBgAlpha,
    textPrimary,
    textSecondary,
    textMuted,
    inputPlaceholder: ensureContrast(d.inputPlaceholder, over(d.inputBg), AA_TEXT),
    badgeText: ensureContrast(d.badgeText, over(d.badgeBg), AA_TEXT),
    accentText: ensureContrast(d.accent, [...cards, ...over(d.accentBg)], AA_TEXT),
    status,
    ...hero,
  };
}

export function resolveTheme(
  base: BaseTheme,
  gradientFrom: string,
  gradientTo: string,
  accentColor: string,
  cardOpacity?: number | null,
  fontId?: string | null
): ResolvedTheme {
  // Deriving readable text takes about a millisecond, and pickers resolve many
  // themes per render, so results are cached. Treat them as read-only.
  const key = [base, gradientFrom, gradientTo, accentColor, cardOpacity, fontId].join("|");
  const cached = resolvedCache.get(key);
  if (cached) return cached;
  const theme = readableText(
    resolveBaseLook(base, gradientFrom, gradientTo, accentColor, cardOpacity, fontId),
    base
  );
  if (resolvedCache.size >= RESOLVED_CACHE_LIMIT) resolvedCache.clear();
  resolvedCache.set(key, theme);
  return theme;
}

const RESOLVED_CACHE_LIMIT = 500;
const resolvedCache = new Map<string, ResolvedTheme>();

function resolveBaseLook(
  base: BaseTheme,
  gradientFrom: string,
  gradientTo: string,
  accentColor: string,
  cardOpacity?: number | null,
  fontId?: string | null
): ThemeDraft {
  const { r: aR, g: aG, b: aB } = hex2rgb(accentColor);
  const accentRgb = `${aR},${aG},${aB}`;
  const accentFg = getReadableText(accentColor);

  const { h: h1, s: s1, l: l1 } = hex2hsl(gradientFrom);
  const { h: h2, s: s2, l: l2 } = hex2hsl(gradientTo);

  // Custom heading font (lib/fonts.ts); null → each base's default below
  const customHeadingFont = getHeadingFontValue(fontId);

  const resolvedCardOpacity = cardOpacity ?? getDefaultCardOpacity(base);

  if (base === "DARK") {
    // Use hue/saturation from gradient inputs; clamp lightness very dark (8/11/7%).
    // Saturation caps were 20/16/12 — raised so vivid gradient picks read as
    // rich color instead of near-grey.
    const pageBg = `linear-gradient(135deg, hsl(${h1},${Math.min(s1, 36)}%,8%) 0%, hsl(${h2},${Math.min(s2, 30)}%,11%) 50%, hsl(${h1},${Math.min(s1, 24)}%,7%) 100%)`;
    // Orb glows: ensure minimum lightness so they're visible on the dark bg (0.22/0.16, was 0.18/0.12)
    const glowL1 = Math.max(l1, 55);
    const glowL2 = Math.max(l2, 55);
    return {
      gradientFrom,
      gradientTo,
      pageBg,
      pageDecoration: "dark-orbs",
      pageDecorationBg1: `radial-gradient(circle, hsla(${h1},${s1}%,${glowL1}%,0.22) 0%, transparent 70%)`,
      pageDecorationBg2: `radial-gradient(circle, hsla(${h2},${s2}%,${glowL2}%,0.16) 0%, transparent 70%)`,
      textPrimary: "#ffffff",
      textSecondary: "#a1a1aa",
      textMuted: "#71717a",
      headingFont: customHeadingFont ?? "inherit",
      accent: accentColor,
      accentRgb,
      accentFg,
      accentBg: `rgba(${accentRgb},0.15)`,
      accentBorder: `rgba(${accentRgb},0.3)`,
      accentShadow: `0 0 24px rgba(${accentRgb},0.35)`,
      cardBg: `hsla(${h1},${Math.min(s1, 15)}%,10%,${resolvedCardOpacity})`,
      cardBgAlpha: resolvedCardOpacity,
      cardBorder: `hsla(${h1},${Math.min(s1, 20)}%,20%,0.4)`,
      cardRadius: "20px",
      cardShadow: "none",
      inputBg: `hsla(${h1},${Math.min(s1, 15)}%,8%,0.6)`,
      inputBorder: `hsla(${h1},${Math.min(s1, 20)}%,25%,0.3)`,
      inputText: "#ffffff",
      inputPlaceholder: "#71717a",
      pillBg: `hsla(${h1},${Math.min(s1, 20)}%,15%,0.5)`,
      pillBorder: `hsla(${h1},${Math.min(s1, 20)}%,22%,0.3)`,
      badgeBg: `rgba(${accentRgb},0.2)`,
      badgeText: accentColor,
      btnRadius: "14px",
      btnFontWeight: "700",
      btnTransform: "none",
      avatarGradient: `linear-gradient(135deg, ${gradientFrom}, ${gradientTo})`,
    };
  }

  if (base === "SOFT") {
    // Page bg: very light tint from gradientFrom hue; blobs use the actual colors.
    // Saturation cap 20→34 so vivid pastels tint the page visibly.
    const pageBg = `hsl(${h1},${Math.min(s1, 34)}%,97%)`;
    const blobL1 = Math.min(l1, 82);
    const blobL2 = Math.min(l2, 82);
    return {
      gradientFrom,
      gradientTo,
      pageBg,
      pageDecoration: "soft-blobs",
      pageDecorationBg1: `radial-gradient(circle, hsla(${h1},${s1}%,${blobL1}%,0.62) 0%, transparent 70%)`,
      pageDecorationBg2: `radial-gradient(circle, hsla(${h2},${s2}%,${blobL2}%,0.46) 0%, transparent 70%)`,
      textPrimary: "#1c1917",
      textSecondary: "#44403c",
      textMuted: "#87807b",
      headingFont: customHeadingFont ?? "Georgia, 'Times New Roman', serif",
      accent: accentColor,
      accentRgb,
      accentFg,
      accentBg: `rgba(${accentRgb},0.18)`,
      accentBorder: `rgba(${accentRgb},0.35)`,
      accentShadow: `0 4px 20px rgba(${accentRgb},0.3)`,
      cardBg: `rgba(255,255,255,${resolvedCardOpacity})`,
      cardBgAlpha: resolvedCardOpacity,
      cardBorder: `hsla(${h1},${Math.min(s1, 15)}%,85%,0.5)`,
      cardRadius: "24px",
      cardShadow: "0 4px 24px rgba(0,0,0,0.06)",
      inputBg: `hsla(${h1},${Math.min(s1, 15)}%,92%,0.5)`,
      inputBorder: `hsla(${h1},${Math.min(s1, 20)}%,85%,0.4)`,
      inputText: "#1c1917",
      inputPlaceholder: "#a8a29e",
      pillBg: `hsla(${h1},${Math.min(s1, 30)}%,90%,0.5)`,
      pillBorder: `hsla(${h1},${Math.min(s1, 20)}%,82%,0.4)`,
      badgeBg: "rgba(0,0,0,0.06)",
      badgeText: "#78716c",
      btnRadius: "18px",
      btnFontWeight: "700",
      btnTransform: "none",
      avatarGradient: `linear-gradient(135deg, ${gradientFrom}, ${gradientTo})`,
    };
  }

  // BOLD: full-page vivid gradient; white cards float on top
  const pageBg = `hsl(${h1},${Math.min(s1, 10)}%,98%)`;
  return {
    gradientFrom,
    gradientTo,
    pageBg,
    pageDecoration: "bold-hero",
    pageDecorationBg1: `linear-gradient(160deg, ${gradientFrom} 0%, ${gradientTo} 100%)`,
    pageDecorationBg2: "none",
    textPrimary: "#0a0a0a",
    textSecondary: "#52525b",
    textMuted: "#71717a",
    headingFont: customHeadingFont ?? "inherit",
    accent: accentColor,
    accentRgb,
    accentFg,
    accentBg: `rgba(${accentRgb},0.12)`,
    accentBorder: `rgba(${accentRgb},0.25)`,
    accentShadow: "none",
    cardBg: `rgba(255,255,255,${resolvedCardOpacity})`,
    cardBgAlpha: resolvedCardOpacity,
    cardBorder: "rgba(255,255,255,0.55)",
    cardRadius: "24px",
    cardShadow: "0 8px 40px rgba(0,0,0,0.18)",
    inputBg: `hsla(${h1},${Math.min(s1, 10)}%,96%,0.5)`,
    inputBorder: `hsla(${h1},${Math.min(s1, 15)}%,88%,0.6)`,
    inputText: "#0a0a0a",
    inputPlaceholder: "#a1a1aa",
    pillBg: `hsla(${h1},${Math.min(s1, 20)}%,92%,0.5)`,
    pillBorder: "transparent",
    badgeBg: `rgba(${accentRgb},0.12)`,
    badgeText: accentColor,
    btnRadius: "14px",
    btnFontWeight: "900",
    btnTransform: "uppercase",
    avatarGradient: `linear-gradient(135deg, ${gradientFrom}, ${gradientTo})`,
  };
}

/** The stored theme fields an event page needs; every event query selects at least these. */
interface EventThemeFields {
  baseTheme: BaseTheme;
  gradientFrom: string;
  gradientTo: string;
  accentColor: string;
  cardOpacity?: number | null;
  fontId?: string | null;
}

/** Resolves an event's stored theme; an event without one gets the Dark defaults. */
export function resolveEventTheme(theme: EventThemeFields | null | undefined): ResolvedTheme {
  const fallback = BASE_THEMES[0];
  return resolveTheme(
    theme?.baseTheme ?? fallback.id,
    theme?.gradientFrom ?? fallback.defaultGradientFrom,
    theme?.gradientTo ?? fallback.defaultGradientTo,
    theme?.accentColor ?? fallback.defaultAccent,
    theme?.cardOpacity,
    theme?.fontId
  );
}

/** The app shell's dark surface as a resolved theme, for shared controls outside events. */
export const APP_SHELL_THEME = resolveTheme(
  "DARK",
  APP_SHELL.accent,
  APP_SHELL.accentSecondary,
  APP_SHELL.accent
);

/** DARK-based themes (the app shell included) sit on a dark ground. */
export function isDarkTheme(t: ResolvedTheme): boolean {
  return t.pageDecoration === "dark-orbs";
}

/**
 * App chrome over an event page (the host bar, its panels and dialogs) stays on the
 * dark shell but keeps the event's accent. This is that look as a resolved theme: DARK
 * built from the event's own colors, so chrome controls read theme fields too.
 */
export function chromeTheme(t: ResolvedTheme): ResolvedTheme {
  return resolveTheme("DARK", t.gradientFrom, t.gradientTo, t.accent);
}
