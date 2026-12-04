import { NextIntlClientProvider } from "next-intl";
import { getSiteRequestLocale, getTranslator } from "@/i18n/server";
import { loadMessages } from "@/i18n/catalogs";
import { locales } from "@/i18n/config";
import { getSessionUser } from "@/lib/session-user";
import { PageContent } from "@/components/ui/PageContent";
import GlobalHeader from "@/components/ui/GlobalHeader";
import type { Metadata } from "next";
import { connection } from "next/server";
import { themeFontVariables } from "./fonts";
import "./globals.css";

const baseMetadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"),
  title: {
    default: "RSVP to Me",
    template: "%s | RSVP to Me",
  },
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/apple-icon.png",
  },
  openGraph: {
    type: "website",
    siteName: "RSVP to Me",
  },
};

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator(await getSiteRequestLocale());
  return { ...baseMetadata, description: t("Ui.Common.siteDescription") };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  await connection();
  // The root layout survives client-side navigation, so it follows the site
  // language; event pages apply their own language in app/e/[slug]/layout.tsx.
  const locale = await getSiteRequestLocale();
  const messages = await loadMessages(locale);
  const user = await getSessionUser();
  const translate = await getTranslator(locale);

  return (
    <html
      lang={locale}
      dir={locales[locale].dir}
      className={`${themeFontVariables} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <NextIntlClientProvider locale={locale} messages={{ Ui: messages.Ui }}>
          <PageContent
            skipLabel={translate("Ui.Common.skipToContent")}
            header={<GlobalHeader user={user} />}
          >
            {children}
          </PageContent>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
