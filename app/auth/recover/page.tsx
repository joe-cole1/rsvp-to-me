import { cookies } from "next/headers";
import { getLocale } from "next-intl/server";
import { view } from "@/lib/recovery/flow";
import { cookieName } from "@/lib/recovery/grant";
import { Wizard } from "@/lib/recovery/Wizard";
import { resolveLocale } from "@/i18n/config";

export default async function RecoveryPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; provider?: string }>;
}) {
  const { status, provider } = await searchParams;
  return (
    <Wizard
      state={await view((await cookies()).get(cookieName)?.value || "", false)}
      status={status}
      provider={provider}
      locale={resolveLocale(await getLocale())}
      upgrade={false}
    />
  );
}
