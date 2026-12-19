// ============================================================
// API 鍵を発行した直後に届く 1 通（Resend・MAIL_FROM 経由、reply-to support@vet402.com）。
// 鍵の全文は載せず、先頭だけと YOUR_KEY の置き換えで curl と MCP JSON を渡す。
// 送信の仕組みは src/lib/mail/send.ts のまま。signup と dashboard の鍵作成の成功後に fire-and-forget。
// ============================================================
import {
  apiKeyMailPrefix,
  keyedFirstCallDecisionCurl,
  keyedFirstCallHostedMcpJson,
} from "@/lib/docs/signup-first-call";
import { sendMail } from "@/lib/mail/send";
import { SITE_URL } from "@/lib/site-url";
import { SUPPORT_EMAIL } from "@/lib/support";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const KEY_ISSUANCE_MAIL_SUBJECT = "Your vet402 API key is ready";

export function buildKeyIssuanceMail(input: {
  keyPrefix: string;
  siteUrl?: string;
}): { subject: string; text: string } {
  const siteUrl = input.siteUrl ?? SITE_URL;
  const curl = keyedFirstCallDecisionCurl("YOUR_KEY", siteUrl);
  const mcp = keyedFirstCallHostedMcpJson("YOUR_KEY", siteUrl);
  const text = [
    "Hi,",
    "",
    "Here is how to make a first keyed call with the API key you just created.",
    "",
    `Your key starts with ${input.keyPrefix}. Paste the full secret you copied on screen wherever this message says YOUR_KEY.`,
    "",
    "One line (resolve, then decision):",
    curl,
    "",
    "MCP client config (Cursor or Claude Desktop, HTTP transport):",
    mcp,
    "",
    `More examples: ${siteUrl}/docs/api#quickstart`,
    "",
    "If you did not create this key, you can ignore this email.",
    "",
    "vet402",
  ].join("\n");
  return { subject: KEY_ISSUANCE_MAIL_SUBJECT, text };
}

export function queueKeyIssuanceMail(input: { to: string; apiKey: string; siteUrl?: string }): void {
  const to = input.to.trim();
  if (!to) return;
  const mail = buildKeyIssuanceMail({
    keyPrefix: apiKeyMailPrefix(input.apiKey),
    siteUrl: input.siteUrl,
  });
  void sendMail({
    to,
    subject: mail.subject,
    text: mail.text,
    replyTo: SUPPORT_EMAIL,
  }).then((outcome) => {
    if ("sent" in outcome && outcome.sent) return;
    if ("skipped" in outcome) return;
    logServerErrorSafe(
      "key-issuance-mail",
      new Error("sent" in outcome ? `send_failed: ${outcome.error}` : "send_failed"),
    );
  });
}