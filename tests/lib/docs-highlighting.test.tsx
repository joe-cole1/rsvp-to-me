// The guides are highlighted on the server with only the languages they use
// (components/docs/DocsPanel.tsx). This fails when a guide adds a code fence whose
// language the full highlighter knows and that list lacks. Translated guides share
// the English code blocks (docs-localization.test.tsx), so English covers them all.
// Compare block classes, text, and highlight coverage rather than raw span markup
// because DocsPanel imports grammars from top-level highlight.js while bare
// rehypeHighlight uses lowlight's nested copy, which can emit different spans across
// minor highlight.js releases.
import React from "react";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { describe, expect, it, vi } from "vitest";
import DocsPanel, { type PanelDoc } from "@/components/docs/DocsPanel";
import { loadDocs } from "@/lib/docs";
import english from "@/messages/en-US.json";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, cache: (fn: unknown) => fn };
});

const codeBlocks = (html: string) => html.match(/<pre>[\s\S]*?<\/pre>/g) ?? [];
const codeClass = (block: string) => block.match(/<code\b[^>]*\bclass="([^"]*)"/)?.[1] ?? "";
const blockText = (block: string) => block.replace(/<[^>]+>/g, "");
const hasHighlightTokens = (block: string) => /<span\b[^>]*\bclass="[^"]*\bhljs-/.test(block);

function renderPanel(docs: PanelDoc[]) {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en-US"
      messages={{ Ui: { Docs: english.Ui.Docs } }}
      timeZone="UTC"
    >
      <DocsPanel docs={docs} />
    </NextIntlClientProvider>
  );
}

describe("documentation highlighting", () => {
  it.each(["admin", "host"] as const)("matches the full highlighter for %s guides", async (who) => {
    const docs = await loadDocs(who);
    expect(docs.length).toBeGreaterThan(0);
    for (const doc of docs) {
      const full = renderToStaticMarkup(
        <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
          {doc.content}
        </ReactMarkdown>
      );
      const fullBlocks = codeBlocks(full);
      const panelBlocks = codeBlocks(renderPanel([doc]));
      expect(panelBlocks, doc.slug).toHaveLength(fullBlocks.length);
      for (const [index, fullBlock] of fullBlocks.entries()) {
        const panelBlock = panelBlocks[index] ?? "";
        const label = `${doc.slug} block #${index + 1} (${codeClass(fullBlock) || "plain"})`;
        expect(codeClass(panelBlock), label).toBe(codeClass(fullBlock));
        expect(blockText(panelBlock), label).toBe(blockText(fullBlock));
        if (hasHighlightTokens(fullBlock)) {
          expect(hasHighlightTokens(panelBlock), label).toBe(true);
        }
      }
    }
  });

  it("highlights shell samples", () => {
    const html = renderPanel([
      {
        slug: "sample",
        title: "Sample",
        description: "",
        category: "Guides",
        content: "```bash\necho hi\n```",
      },
    ]);
    expect(html).toContain("hljs-built_in");
  });

  it("detects when a guide uses a common language missing from DocsPanel", () => {
    const content = "```python\ndef greet():\n  return 1\n```";
    const full = renderToStaticMarkup(
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
        {content}
      </ReactMarkdown>
    );
    const panel = renderPanel([
      {
        slug: "sample",
        title: "Sample",
        description: "",
        category: "Guides",
        content,
      },
    ]);
    expect(hasHighlightTokens(codeBlocks(full)[0] ?? "")).toBe(true);
    expect(hasHighlightTokens(codeBlocks(panel)[0] ?? "")).toBe(false);
  });
});
