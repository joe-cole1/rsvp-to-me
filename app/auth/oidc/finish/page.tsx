import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { CaptchaProvider } from "@/components/ui/CaptchaProvider";
import { getRequestTranslator } from "@/i18n/server";
import { getCaptchaSiteKey } from "@/lib/captcha";
import { isOpenRegistrationActive } from "@/lib/auth";
import { continuationAction, currentProvider, pendingIdentity } from "@/lib/oidc";
import { formReceipt, linkContinuationState } from "@/lib/oidc-account";
import { getSession } from "@/lib/session";
import FinishForm from "./FinishForm";

export async function generateMetadata(): Promise<Metadata> {
  const tr = await getRequestTranslator();
  return { title: tr("Ui.Oidc.metadataTitle"), robots: { index: false, follow: false } };
}

export default async function FinishPage() {
  const pending = await pendingIdentity().catch(() => null);
  if (!pending) redirect("/auth/sign-in?error=oidc");
  const { row, proof } = pending;
  const provider = await currentProvider(row).catch(() => null);
  if (!provider) redirect("/auth/sign-in?error=oidc");
  const session = await getSession();
  let action = continuationAction(row, session);
  let replaceMethodId: string | undefined;
  let promote = false;
  let existingName = "";
  if (action === "link" && session?.sessionId) {
    const linkState = await linkContinuationState(session.userId, session.sessionId, provider);
    if (!linkState.canLink) {
      action = "signin";
    } else {
      replaceMethodId = linkState.replaceMethodId;
      promote = Boolean(proof.register && linkState.isGuest);
      existingName = linkState.name;
    }
  }
  return (
    <CaptchaProvider
      nonce={(await headers()).get("x-nonce") ?? undefined}
      siteKey={getCaptchaSiteKey()}
      bypass={session?.role === "ADMIN"}
    >
      <FinishForm
        action={action}
        provider={provider.label}
        replaceMethodId={replaceMethodId}
        promote={promote}
        receipt={formReceipt(row.id, session?.sessionId)}
        initialName={action === "register" ? proof.name : promote ? existingName || proof.name : ""}
        open={(action === "register" || promote) && (await isOpenRegistrationActive())}
      />
    </CaptchaProvider>
  );
}
