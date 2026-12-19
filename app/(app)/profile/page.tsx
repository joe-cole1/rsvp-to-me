import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getUserProfile } from "@/app/actions/profile";
import { securityMethods } from "@/app/actions/security-methods";
import { getRequestTranslator } from "@/i18n/server";
import ProfileClient from "./ProfileClient";
import { getChannelConfig } from "@/lib/config";
import { savedCodeStatus } from "@/lib/recovery/saved-codes";
import { getSessionUser } from "@/lib/session-user";

// "Profile | RSVP to Me": the root layout's title template adds the brand.
export async function generateMetadata(): Promise<Metadata> {
  const tr = await getRequestTranslator();
  return { title: tr("Ui.Profile.metadataTitle"), description: tr("Ui.Profile.description") };
}

export default async function ProfilePage() {
  const [profile, channelConfig, security] = await Promise.all([
    getUserProfile(),
    getChannelConfig(),
    securityMethods(),
  ]);

  if (!profile) {
    redirect("/auth/sign-in");
  }

  const user = await getSessionUser();
  const codes = user?.role === "ADMIN" ? await savedCodeStatus(user.id) : null;

  return (
    <ProfileClient
      initialProfile={profile}
      channelConfig={channelConfig}
      security={security}
      recoveryCodes={
        codes && { remaining: codes.remaining, total: codes.total, createdAt: codes.createdAt }
      }
    />
  );
}
