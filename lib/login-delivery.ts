import "server-only";
import { after } from "next/server";
import type { MagicToken } from "@/app/generated/prisma/client";
import { getTranslator } from "@/i18n/server";
import type { Locale } from "@/i18n/config";
import { eligible, provider, type Binding } from "./login-methods";
import { db } from "./db";
import { sendAccountSms, sendMagicLinkSms } from "./sms";
import { sendMagicLinkEmail, sendRenderedEmail } from "./email";
import { createTransportContext, unconfirmed } from "./notifications/transport";
import { startDeliveryDiagnostic } from "./delivery-diagnostics";
import { sendGateway } from "./apprise/gateways";
import { loginEndpoint } from "./notifications/push";
import { buildTelegramGatewayUrl } from "./apprise/builders";
import {
  resolveFreshTelegramAndAppriseConfig,
  verifyTelegramPrivateChatWithSignal,
} from "./apprise/telegram";
import { sendAppriseNotificationWithSignal } from "./apprise/client";
import { logger, safeErrorFields } from "./logger";
import { deliveryErrorFields, outcomeFields } from "./delivery-error";
import type { AttemptOutcome } from "./notifications/types";

const context = createTransportContext();
const skip: AttemptOutcome = { status: "skipped", reason: "unavailable" };
type Message = {
  userId: string;
  target: Binding;
  locale: Locale;
  challenge?: { record: MagicToken; code: string; link?: string };
  // Which security notice to send when there is no challenge.
  notice?: "notice" | "recoveryCreated" | "recoveryUsed";
};
export function enqueueProof(challenge: NonNullable<Message["challenge"]>, locale: Locale) {
  const { record } = challenge;
  if (record.channel)
    enqueue({
      userId: record.userId,
      target: { ...record, channel: record.channel },
      challenge,
      locale,
    });
}
export function enqueue(message: Message) {
  after(async () => {
    const ch = message.target.channel;
    const channel =
      ch === "email" || ch === "sms" || ch === "signal" || ch === "telegram" ? ch : "apprise";
    try {
      const result = await deliver(message);
      if (result.status === "failed" || result.status === "uncertain")
        logger.warn("auth.delivery_failed", {
          ...safeErrorFields(new Error()),
          ...outcomeFields(result),
          channel,
        });
    } catch (err) {
      logger.warn("auth.delivery_failed", { ...deliveryErrorFields(err), channel });
    }
  });
}

async function deliver({ userId, target, challenge, locale, notice = "notice" }: Message) {
  const { channel, destination, connectionId, connectionGeneration } = target;
  const t = await getTranslator(locale);
  const body = challenge?.code ?? t(`Ui.Login.${notice}`);
  async function authorize() {
    if (!challenge) return !!(await db.user.findFirst({ where: { id: userId, deletedAt: null } }));
    const { record } = challenge;
    return (
      !!(await db.magicToken.findFirst({
        where: { id: record.id, userId, used: false, expiresAt: { gt: new Date() } },
      })) && (await eligible(db, userId, target, record.methodId, record.type === "LOGIN"))
    );
  }
  if (channel === "signal" && destination)
    return sendGateway({
      channel,
      to: destination,
      category: "account",
      body,
      context,
      authorize,
      requireEnabled: true,
    });
  if ((channel === "sms" || channel === "email") && destination) {
    // The transport context turns a thrown error into "unconfirmed". Keep the
    // original so the log can say why the message failed.
    let failure: { error: unknown } | undefined;
    const send = async (): Promise<AttemptOutcome> => {
      if (!(await authorize())) return skip;
      if (challenge?.link) {
        const send = channel === "email" ? sendMagicLinkEmail : sendMagicLinkSms;
        await send(destination, challenge.link, locale, challenge.code);
      } else if (channel === "email") {
        await sendRenderedEmail(
          {
            to: destination,
            subject: t("Ui.Login.subject"),
            html: "<p>" + body + "</p>",
            text: body,
          },
          "account"
        );
      } else await sendAccountSms(destination, body);
      return { status: "accepted" };
    };
    const result = await context.run(
      () =>
        send().catch((error: unknown) => {
          failure = { error };
          throw error;
        }),
      unconfirmed
    );
    if (failure) throw failure.error;
    return result;
  }
  const finish = startDeliveryDiagnostic(
    channel === "telegram" ? "telegram" : "apprise",
    "account",
    "apprise"
  );
  const result = await context.run<AttemptOutcome>(async (signal) => {
    if (!(await authorize())) return skip;
    if (channel === "telegram" && destination) {
      const { telegramConfig: bot } = await resolveFreshTelegramAndAppriseConfig();
      if (
        bot.status !== "configured" ||
        bot.botId !== target.botId ||
        !(await verifyTelegramPrivateChatWithSignal(bot.botToken, destination, signal)).ok
      )
        return skip;
      const { appriseConfig: api, telegramConfig: fresh } =
        await resolveFreshTelegramAndAppriseConfig();
      if (
        api.status !== "configured" ||
        fresh.status !== "configured" ||
        fresh.botId !== target.botId ||
        !(await authorize()) ||
        signal.aborted
      )
        return skip;
      const urls = buildTelegramGatewayUrl({ botToken: fresh.botToken, chatId: destination });
      return sendAppriseNotificationWithSignal(
        api,
        {
          urls,
          body: challenge ? "<code>" + challenge.code + "</code>" : body,
          format: challenge ? "html" : "text",
        },
        signal
      );
    }
    if (!connectionId || !connectionGeneration) return skip;
    const endpoint = await loginEndpoint(
      userId,
      connectionId,
      connectionGeneration,
      provider(channel)
    );
    if (!endpoint || !(await authorize()) || signal.aborted) return skip;
    return sendAppriseNotificationWithSignal(
      endpoint.api,
      { urls: endpoint.urls, body, format: "text" },
      signal
    );
  }, unconfirmed);
  finish([result]);
  return result;
}
