import nodemailer from "nodemailer";
import { cloudflareApiSendUrl, type resolveEffectiveDeliveryDetails } from "../delivery-policy.cjs";
import { sendAppriseNotificationWithSignal } from "../apprise/transport";

// Before migrations there are no diagnostic tables. Only send through the
// exact proposed route. Receipt, not a provider acknowledgement, proves access.
export async function deliver(
  details: ReturnType<typeof resolveEffectiveDeliveryDetails>,
  to: string,
  code: string
) {
  const subject = "RSVP to Me · Administrator recovery";
  const text =
    "Your confirmation code is " +
    code +
    ". Only enter this code in the recovery wizard you opened. Never share it.";
  const mail = { from: details.from, to, subject, text, html: "<p>" + text + "</p>" };
  const signal = AbortSignal.timeout(15000);
  const provider = details.emailSelection.provider;
  if (provider === "smtp" && details.smtpConfig) {
    const { host, port, secure, user, pass } = details.smtpConfig;
    await nodemailer
      .createTransport({
        host,
        port,
        secure,
        auth: user ? { user, pass } : undefined,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        disableFileAccess: true,
        disableUrlAccess: true,
      })
      .sendMail(mail);
    return;
  }
  if (provider === "cloudflare_api" && details.cloudflareApiConfig) {
    const { accountId, apiToken } = details.cloudflareApiConfig;
    const url = cloudflareApiSendUrl(accountId);
    if (!url) throw Error("account");
    const res = await fetch(url, {
      method: "POST",
      signal,
      redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiToken },
      body: JSON.stringify(mail),
    });
    if (res.ok && (await res.json()).success === true) return;
  }
  if (provider === "apprise" && details.appriseEmailGateway) {
    const { raw, api } = details.appriseEmailGateway;
    const [base, mode] = raw.split("?");
    const sender = details.from.match(/<([^<>]+)>$/)?.[1] ?? details.from;
    const urls =
      base +
      "/" +
      encodeURIComponent(to) +
      "?" +
      mode +
      "&from=" +
      encodeURIComponent(sender) +
      "&overflow=upstream";
    const result = await sendAppriseNotificationWithSignal(
      api,
      { urls, title: subject, body: mail.html, format: "html" },
      signal
    );
    if (result.status === "accepted") return;
  }
  throw Error("delivery");
}
