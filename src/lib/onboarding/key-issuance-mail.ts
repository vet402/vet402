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
import { celoExampleDecisionCurl, type CeloPublicExample } from "@/lib/docs/celo-example-snippets";
import { getCeloPublicExample } from "@/lib/docs/celo-example";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";
import { getAccountById } from "@/lib/db/accounts";
import { sendMail } from "@/lib/mail/send";
import { SITE_URL, allowedSiteOrigin } from "@/lib/site-url";
import { SUPPORT_EMAIL } from "@/lib/support";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe, logServerErrorSafe } from "@/lib/util/log-safe";

export const KEY_ISSUANCE_MAIL_SUBJECT = "Your vet402 API key is ready";

export function buildKeyIssuanceMail(input: {
  keyPrefix?: string;
  siteUrl?: string;
  celoExample?: CeloPublicExample | null;
}): { subject: string; text: string } {
  const siteUrl = allowedSiteOrigin(input.siteUrl ?? SITE_URL);
  const curl = keyedFirstCallDecisionCurl("YOUR_KEY", siteUrl);
  const mcp = keyedFirstCallHostedMcpJson("YOUR_KEY", siteUrl);
  const keyHint =
    input.keyPrefix !== undefined
      ? `Your key starts with ${input.keyPrefix}. Paste the full secret you copied on screen wherever this message says YOUR_KEY.`
      : "Paste the full secret you copied on screen wherever this message says YOUR_KEY.";
  const lines = [
    "Hi,",
    "",
    "Here is how to make a first keyed call with the API key you just created.",
    "",
    keyHint,
    "",
    "One line (resolve, then decision):",
    curl,
  ];
  if (input.celoExample) {
    lines.push("", "On Celo:", celoExampleDecisionCurl("YOUR_KEY", siteUrl, input.celoExample));
  }
  lines.push(
    "",
    "MCP client config (Cursor or Claude Desktop, HTTP transport):",
    mcp,
    "",
    `More examples: ${siteUrl}/docs/api#quickstart`,
    "",
    "If you did not create this key, you can ignore this email.",
    "",
    "vet402",
  );
  const text = lines.join("\n");
  return { subject: KEY_ISSUANCE_MAIL_SUBJECT, text };
}

/** Mails per account in 24 hours after a key is created or its secret is replaced. The key itself is shown on screen. */
export const KEY_ISSUANCE_MAILS_PER_DAY = 5;

export function queueKeyIssuanceMail(input: {
  to: string;
  apiKey: string;
  siteUrl?: string;
  /** Signup shows the full secret on screen; skip mailing even a prefix hint. */
  omitKeyPrefix?: boolean;
  celoExample?: CeloPublicExample | null;
}): void {
  const to = input.to.trim();
  if (!to) return;
  const mail = buildKeyIssuanceMail({
    keyPrefix: input.omitKeyPrefix ? undefined : apiKeyMailPrefix(input.apiKey),
    siteUrl: input.siteUrl,
    celoExample: input.celoExample ?? null,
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

/** Account lookup and mail run only after the HTTP response (rotate/create must not lose the one-time secret). */
export function scheduleKeyIssuanceMailForUser(input: {
  userId: string;
  apiKey: string;
  siteUrl?: string;
}): void {
  try {
    runAfterResponse(async () => {
      const account = await getAccountById(input.userId);
      if (!account?.email) return;
      const quota = await consumeIpRateLimit(`key_issuance_mail:${input.userId}`, KEY_ISSUANCE_MAILS_PER_DAY, 24 * 60 * 60_000);
      if (!quota.allowed) return;
      let celoExample: CeloPublicExample | null = null;
      try {
        celoExample = await getCeloPublicExample();
      } catch (error) {
        logAndSwallowSafe("key-issuance-mail.celo_example")(error);
      }
      queueKeyIssuanceMail({
        to: account.email,
        apiKey: input.apiKey,
        siteUrl: input.siteUrl,
        omitKeyPrefix: true,
        celoExample,
      });
    });
  } catch (error) {
    logAndSwallowSafe("key-issuance-mail.schedule")(error);
  }
}