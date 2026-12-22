import { publicMethods } from "@/lib/passkey-origin";
import { config, services } from "@/lib/login-methods";
import { db } from "@/lib/db";
import { hashToken } from "@/lib/hash";
import { getRequestTranslator } from "@/i18n/server";
import type { Metadata } from "next";
import SignInForm from "./SignInForm";
import { isOpenRegistrationActive } from "@/lib/auth";
import { CaptchaProvider } from "@/components/ui/CaptchaProvider";
import { getCaptchaSiteKey } from "@/lib/captcha";
import { getSessionUser } from "@/lib/session-user";
import { headers } from "next/headers";

export async function generateMetadata(): Promise<Metadata> {
  const tr = await getRequestTranslator();
  return { title: tr("Ui.Auth.signInMetadataTitle") };
}

export const dynamic = "force-dynamic";

export default async function SignInPage(props: {
  searchParams: Promise<{ welcome?: string; redirect?: string }>;
}) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const { redirect, welcome } = await props.searchParams;
  const ref =
    welcome && /^[a-f0-9]{64}$/.test(welcome)
      ? await db.welcomeReference.findFirst({
          where: { hash: hashToken(welcome), expiresAt: { gt: new Date() } },
        })
      : null;
  const prefill = ref
    ? (
        await db.user.findFirst({
          where: { id: ref.userId, deletedAt: null },
          select: { email: true },
        })
      )?.email
    : null;
  const [openRegistration, sessionUser, map] = await Promise.all([
    isOpenRegistrationActive(),
    getSessionUser(),
    config(),
  ]);
  const enabled = await services(map);
  return (
    <CaptchaProvider
      siteKey={getCaptchaSiteKey()}
      bypass={sessionUser?.role === "ADMIN"}
      nonce={nonce}
    >
      <SignInForm
        initial={enabled.includes("email") ? (prefill ?? "") : ""}
        options={publicMethods(map)}
        enabled={enabled}
        openRegistration={openRegistration}
        redirect={redirect}
      />
    </CaptchaProvider>
  );
}
