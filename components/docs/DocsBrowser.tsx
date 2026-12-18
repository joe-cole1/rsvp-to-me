"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useTranslations } from "next-intl";
import { Search, FileText } from "lucide-react";
import { APP_SHELL_THEME } from "@/lib/theme";
import { Input } from "@/components/ui/Field";
import { NavItem } from "@/components/ui/NavItem";
import type { PanelDoc } from "./DocsPanel";

const SelectDocContext = createContext<(slug: string, hash: string) => void>(() => {});

/** A Markdown link to another guide: opens it in the panel instead of navigating. */
export function DocLink({
  slug,
  hash,
  ...rest
}: { slug: string; hash: string } & Omit<ComponentProps<"a">, "href" | "onClick">) {
  const selectDoc = useContext(SelectDocContext);
  return (
    <a
      href={`#${slug}`}
      onClick={(e) => {
        e.preventDefault();
        selectDoc(slug, hash);
      }}
      {...rest}
    />
  );
}

/** Guide navigation and search around articles that the server already rendered. */
export function DocsBrowser({ docs }: { docs: (PanelDoc & { article: ReactNode })[] }) {
  const t = useTranslations("Ui.Docs");
  const [activeSlug, setActiveSlug] = useState(docs[0]?.slug ?? "");
  const [query, setQuery] = useState("");
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) {
        clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
    };
  }, []);

  function selectDoc(slug: string, hash = "") {
    // A new selection supersedes any scroll scheduled for the previous article.
    if (scrollTimerRef.current !== null) {
      clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
    }

    setActiveSlug(slug);
    if (hash) {
      scrollTimerRef.current = setTimeout(() => {
        scrollTimerRef.current = null;
        document.getElementById(hash)?.scrollIntoView({ behavior: "smooth" });
      }, 50);
    }
  }

  const activeDoc = docs.find((d) => d.slug === activeSlug) ?? docs[0];

  // Search titles + Markdown source (case-insensitive), then group by category, preserving
  // the order categories first appear in the sorted list. An empty query matches everything.
  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const groups = new Map<string, typeof docs>();
    for (const d of docs) {
      if (!d.title.toLowerCase().includes(q) && !d.content.toLowerCase().includes(q)) continue;
      groups.set(d.category, [...(groups.get(d.category) ?? []), d]);
    }
    return [...groups];
  }, [query, docs]);

  if (!activeDoc) {
    return (
      <div style={{ color: APP_SHELL_THEME.textSecondary, fontSize: "14px" }}>
        {t("unavailable")}
      </div>
    );
  }

  return (
    <div className="docs-panel">
      <aside className="docs-panel-sidebar">
        <div style={{ position: "relative", marginBottom: "16px" }}>
          <Search
            size={16}
            style={{
              position: "absolute",
              insetInlineStart: "12px",
              top: "50%",
              transform: "translateY(-50%)",
              color: APP_SHELL_THEME.textSecondary,
              pointerEvents: "none",
            }}
            aria-hidden="true"
          />
          <Input
            theme={APP_SHELL_THEME}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            style={{ paddingInlineStart: "36px" }}
          />
        </div>

        <nav
          aria-label={t("navigation")}
          style={{ display: "flex", flexDirection: "column", gap: "16px" }}
        >
          {grouped.length === 0 && (
            <div
              style={{ color: APP_SHELL_THEME.textSecondary, fontSize: "13px", padding: "8px 4px" }}
            >
              {t("noMatches")}
            </div>
          )}
          {grouped.map(([category, items]) => (
            <div key={category}>
              <div
                style={{
                  fontSize: "12px",
                  fontWeight: 700,
                  color: APP_SHELL_THEME.textSecondary,
                  padding: "0 8px 8px",
                }}
              >
                <span lang={items[0].locale ?? "en-US"} dir={items[0].dir ?? "ltr"}>
                  {category}
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                {items.map((d) => (
                  <NavItem
                    key={d.slug}
                    theme={APP_SHELL_THEME}
                    active={d.slug === activeSlug}
                    onClick={() => selectDoc(d.slug)}
                  >
                    <span lang={d.locale ?? "en-US"} dir={d.dir ?? "ltr"}>
                      {d.title}
                    </span>
                  </NavItem>
                ))}
              </div>
            </div>
          ))}
        </nav>
      </aside>

      <div
        className="docs-panel-main"
        lang={activeDoc.locale ?? "en-US"}
        dir={activeDoc.dir ?? "ltr"}
      >
        <div style={{ marginBottom: "20px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              color: APP_SHELL_THEME.textSecondary,
              fontSize: "12px",
              fontWeight: 700,
              marginBottom: "6px",
            }}
          >
            <FileText size={13} aria-hidden="true" /> {activeDoc.category}
          </div>
          <div style={{ color: APP_SHELL_THEME.textSecondary, fontSize: "14px" }}>
            <span lang={activeDoc.locale ?? "en-US"} dir={activeDoc.dir ?? "ltr"}>
              {activeDoc.description}
            </span>
          </div>
        </div>

        <article
          className="md-body"
          lang={activeDoc.locale ?? "en-US"}
          dir={activeDoc.dir ?? "ltr"}
        >
          <SelectDocContext value={selectDoc}>{activeDoc.article}</SelectDocContext>
        </article>
      </div>
    </div>
  );
}
