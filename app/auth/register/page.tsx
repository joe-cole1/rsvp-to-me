import { publicMethods } from "@/lib/oidc-config";
import { config, services, starts } from "@/lib/login-methods";
import { getRequestTranslator } from "@/i18n/server";
import type { Metadata } from "next";
import RegisterForm from "./RegisterForm";
import { isOpenRegistrationActive } from "@/lib/auth";
import { CaptchaProvider } from "@/components/ui/CaptchaProvider";
import { getCaptchaSiteKey } from "@/lib/captcha";
import { getSessionUser } from "@/lib/session-user";
import { headers } from "next/headers";

export async function generateMetadata(): Promise<Metadata> {
  const tr = await getRequestTranslator();
  return { title: tr("Ui.Auth.registerMetadataTitle") };
}

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const [openRegistration, sessionUser, map] = await Promise.all([
    isOpenRegistrationActive(),
    getSessionUser(),
    config(),
  ]);
  return (
    <CaptchaProvider
      siteKey={getCaptchaSiteKey()}
      bypass={sessionUser?.role === "ADMIN"}
      nonce={nonce}
    >
      <RegisterForm
        options={publicMethods(map)}
        enabled={(await services(map)).filter(starts)}
        openRegistration={openRegistration}
      />
    </CaptchaProvider>
  );
}
