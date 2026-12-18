// Server Component: Markdown parsing and syntax highlighting stay out of the browser.
// DocsBrowser (client) receives each article already rendered.
import "server-only";

import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import plaintext from "highlight.js/lib/languages/plaintext";
import sql from "highlight.js/lib/languages/sql";
import yaml from "highlight.js/lib/languages/yaml";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import remarkCanonicalHeadings from "@/lib/remark-canonical-headings";
import { DocLink, DocsBrowser } from "./DocsBrowser";
import "highlight.js/styles/github-dark.css";
import "./DocsPanel.css";

export interface PanelDoc {
  slug: string;
  title: string;
  description: string;
  category: string;
  /** Markdown source: rendered here, and searched in the browser. */
  content: string;
  locale?: string;
  dir?: "ltr" | "rtl";
}

/** The languages our guides use; tests/lib/docs-highlighting.test.tsx fails when one is missing. */
const languages = { bash, json, plaintext, sql, yaml };

function articleComponents(slugs: Set<string>): Components {
  return {
    // The page (Help, or the admin tab) owns the one h1; an article's own title is an h2
    // styled as the article title.
    h1({ node: _node, className, ...rest }) {
      void _node;
      return <h2 {...rest} className={["md-title", className].filter(Boolean).join(" ")} />;
    },
    a({ node: _node, href, ...rest }) {
      void _node;
      const target = href ?? "";
      const isExternal = /^(https?:)?\/\//i.test(target) || target.startsWith("mailto:");
      if (isExternal)
        return <a href={target} target="_blank" rel="noopener noreferrer" {...rest} />;
      if (target.startsWith("#")) return <a href={target} {...rest} />;
      // Resolve a relative markdown link (e.g. "email.md", "../admin/email.md")
      // to a doc in this panel by its basename slug.
      const [pathPart, hash = ""] = target.split("#");
      const base = pathPart.split("/").pop()?.replace(/\.md$/, "").toLowerCase();
      if (base && slugs.has(base)) return <DocLink slug={base} hash={hash} {...rest} />;
      return <span {...rest} />;
    },
  };
}

export default function DocsPanel({ docs }: { docs: PanelDoc[] }) {
  const components = articleComponents(new Set(docs.map((doc) => doc.slug)));
  return (
    <DocsBrowser
      docs={docs.map((doc) => ({
        ...doc,
        article: (
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkCanonicalHeadings]}
            rehypePlugins={[rehypeSlug, [rehypeHighlight, { languages }]]}
            components={components}
            urlTransform={(url, key, node) => {
              const safeUrl = defaultUrlTransform(url);
              // Keep repository-relative images on GitHub and serve them locally in the app.
              return key === "src" && node.tagName === "img"
                ? safeUrl.replace(/^(?:\.\.\/)*public\/docs\/images\//, "/docs/images/")
                : safeUrl;
            }}
          >
            {doc.content}
          </ReactMarkdown>
        ),
      }))}
    />
  );
}
