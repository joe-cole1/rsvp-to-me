// The guides are highlighted on the server with only the languages they use
// (components/docs/DocsPanel.tsx). This fails when a guide adds a code fence whose
// language the full highlighter knows and that list lacks. Translated guides share
// the English code blocks (docs-localization.test.tsx), so English covers them all.
import React from "react";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { describe, expect, it, vi } from "vitest";
import DocsPanel from "@/components/docs/DocsPanel";
import { loadDocs } from "@/lib/docs";
import english from "@/messages/en-US.json";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, cache: (fn: unknown) => fn };
});

const codeBlocks = (html: string) => html.match(/<pre>[\s\S]*?<\/pre>/g) ?? [];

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
      const panel = renderToStaticMarkup(
        <NextIntlClientProvider
          locale="en-US"
          messages={{ Ui: { Docs: english.Ui.Docs } }}
          timeZone="UTC"
        >
          <DocsPanel docs={[doc]} />
        </NextIntlClientProvider>
      );
      expect(codeBlocks(panel), doc.slug).toEqual(codeBlocks(full));
    }
  });

  it("highlights shell samples", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider
        locale="en-US"
        messages={{ Ui: { Docs: english.Ui.Docs } }}
        timeZone="UTC"
      >
        <DocsPanel
          docs={[
            {
              slug: "sample",
              title: "Sample",
              description: "",
              category: "Guides",
              content: "```bash\necho hi\n```",
            },
          ]}
        />
      </NextIntlClientProvider>
    );
    expect(html).toContain("hljs-built_in");
  });
});
