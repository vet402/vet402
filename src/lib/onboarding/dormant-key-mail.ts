// ============================================================
// 作って 72 時間たっても一度も使われていない API 鍵の持ち主へ、最初の 1 回の打ち方を書いたメールを 1 通だけ送る。
// 2026-12-08 Takeshi 承認（仮説 H-DORMANT-KEY-MAIL）。cron は src/app/api/cron/key-onboarding-mail/route.ts。
//
// - KEY_ONBOARDING_MAIL=1 のときだけ動く（既定はオフ。オフなら DB も読まない）。
// - 対象: 作成から 72 時間以上 30 日以内・取り消されていない・持ち主（api_keys.user_id = accounts.id）にメールがある鍵。
//   持ち主のどの鍵も使われた記録が無いこと（first_used_at / last_used_at / api_usage / decision_usage_daily /
//   api_key_entry のどれにも無い）。owner_relation が self / related の持ち主と、user_id の無い鍵（CLI で作った鍵）は除く。
//   DEV_API_KEY は DB に行を持たないので入らない。
// - 1 人に生涯 1 通。key_onboarding_mail（owner_id が主キー）へ INSERT … ON CONFLICT DO NOTHING で枠を取り、
//   取れた行だけ送る。送れなかったら行を消して次回に回す。1 回の実行で最大 20 通。
// - 鍵の値は DB に無い（key_hash だけ）。本文は鍵を作った日と名前で鍵を指し、鍵そのものも末尾も書かない。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { sendMail, type MailInput, type SendResult } from "@/lib/mail/send";
import { SITE_URL } from "@/lib/site-url";
import { SUPPORT_EMAIL } from "@/lib/support";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const KEY_ONBOARDING_MAIL_MAX_PER_RUN = 20;
export const KEY_ONBOARDING_MIN_AGE_HOURS = 72;
export const KEY_ONBOARDING_MAX_AGE_DAYS = 30;
export const KEY_ONBOARDING_SUBJECT = "Your vet402 key hasn't been used yet";

const QUICKSTART_RESOURCE = "https://api.exa.ai/search";

/**
 * docs の Quickstart 1 と同じ URL（src/app/docs/api/page.tsx）を、鍵が効く GET /api/v1/decision で引く。
 * 2026-12-08 監査 N-6: /check は鍵を照合しない（偽の鍵でも 200）ので、例に使うと鍵の値打ちも打ち間違いも見えない。
 * decision は鍵があれば月の枠から 1 回引き、偽の鍵なら 401 invalid_api_key を返す。
 */
export function firstCallCurl(siteUrl: string = SITE_URL): string {
  return `curl -H "Authorization: Bearer YOUR_KEY" "${siteUrl}/api/v1/decision?url=${encodeURIComponent(QUICKSTART_RESOURCE)}&method=POST"`;
}

export function keyOnboardingMailEnabled(
  env: { KEY_ONBOARDING_MAIL?: string } = { KEY_ONBOARDING_MAIL: process.env.KEY_ONBOARDING_MAIL },
): boolean {
  return env.KEY_ONBOARDING_MAIL?.trim() === "1";
}

/** 鍵の名前は持ち主が付けた自由文。改行を潰し、長さを切る。 */
function displayKeyName(name: string | null): string | null {
  const flat = (name ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return null;
  return flat.length > 60 ? `${flat.slice(0, 57)}...` : flat;
}

export function buildDormantKeyMail(input: {
  keyName: string | null;
  keyCreatedAt: Date;
  siteUrl?: string;
}): { subject: string; text: string } {
  const siteUrl = input.siteUrl ?? SITE_URL;
  const day = input.keyCreatedAt.toISOString().slice(0, 10);
  const name = displayKeyName(input.keyName);
  const which = name ? `The vet402 API key named "${name}" that you created on ${day} (UTC)` : `The vet402 API key you created on ${day} (UTC)`;
  const text = [
    "Hi,",
    "",
    `${which} has not been used yet.`,
    "",
    "This one line makes a first call with it. Replace YOUR_KEY with the key you copied when you created it:",
    "",
    firstCallCurl(siteUrl),
    "",
    `It returns what vet402 recorded when it paid ${QUICKSTART_RESOURCE}, and counts as one lookup on your key. A mistyped key gets 401 invalid_api_key. More examples are in the docs: ${siteUrl}/docs/api#quickstart`,
    "",
    // 2026-12-08 監査 N-5: signup はメールの持ち主を確かめない。他人のアドレスで作られた場合に何もしなくてよいと書く。
    "If you did not create this key, you can ignore this email. Nothing else will be sent.",
    "",
    `This is the only reminder vet402 sends about this key. Reply "stop" and I will not send you reminders like this again.`,
    "",
    "vet402",
  ].join("\n");
  return { subject: KEY_ONBOARDING_SUBJECT, text };
}

type Candidate = { owner_id: string; api_key_id: string; key_name: string | null; key_created_at: string | Date; email: string };

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

async function findCandidates(now: Date, limit: number): Promise<Candidate[]> {
  const db = getDb();
  if (!db) return [];
  const newest = new Date(now.getTime() - KEY_ONBOARDING_MIN_AGE_HOURS * 3_600_000).toISOString();
  const oldest = new Date(now.getTime() - KEY_ONBOARDING_MAX_AGE_DAYS * 86_400_000).toISOString();
  const raw = await db.execute(sql`
    SELECT owner_id, api_key_id, key_name, key_created_at, email FROM (
      SELECT DISTINCT ON (k.user_id)
             k.user_id AS owner_id, k.id AS api_key_id, k.name AS key_name, k.created_at AS key_created_at, a.email
      FROM api_keys k
      JOIN accounts a ON a.id = k.user_id
      WHERE k.user_id IS NOT NULL
        AND k.revoked_at IS NULL
        AND k.created_at <= ${newest}::timestamptz
        AND k.created_at >= ${oldest}::timestamptz
        AND COALESCE(btrim(a.email), '') <> ''
        AND NOT EXISTS (SELECT 1 FROM key_onboarding_mail m WHERE m.owner_id = k.user_id)
        AND NOT EXISTS (
          SELECT 1 FROM api_keys o
          WHERE o.user_id = k.user_id
            AND (
              o.owner_relation IN ('self', 'related')
              OR o.first_used_at IS NOT NULL
              OR o.last_used_at IS NOT NULL
              OR EXISTS (SELECT 1 FROM api_usage u WHERE u.api_key_id = o.id AND u.count > 0)
              OR EXISTS (SELECT 1 FROM decision_usage_daily d WHERE d.api_key_id = o.id)
              OR EXISTS (SELECT 1 FROM api_key_entry e WHERE e.api_key_id = o.id)
            )
        )
      ORDER BY k.user_id, k.created_at ASC
    ) c
    ORDER BY key_created_at ASC
    LIMIT ${limit}
  `);
  return rowsOf<Candidate>(raw);
}

/** 枠を取る。取れたら true。同じ持ち主の行が既にあれば false（並行実行でも 1 本だけが取れる）。 */
async function claim(ownerId: string, apiKeyId: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const raw = await db.execute(sql`
    INSERT INTO key_onboarding_mail (owner_id, api_key_id)
    VALUES (${ownerId}::uuid, ${apiKeyId}::uuid)
    ON CONFLICT (owner_id) DO NOTHING
    RETURNING owner_id
  `);
  return rowsOf(raw).length === 1;
}

async function release(ownerId: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.execute(sql`DELETE FROM key_onboarding_mail WHERE owner_id = ${ownerId}::uuid AND sent_at IS NULL`);
}

async function markSent(ownerId: string, messageId: string, now: Date): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.execute(sql`
    UPDATE key_onboarding_mail SET sent_at = ${now.toISOString()}::timestamptz, message_id = ${messageId || null}
    WHERE owner_id = ${ownerId}::uuid
  `);
}

export type DormantKeyMailResult = {
  enabled: boolean;
  candidates: number;
  sent: number;
  failed: number;
  /** 枠を他の実行が先に取った件数。 */
  lost: number;
  /** RESEND_API_KEY / MAIL_FROM が無く、送らずに止めた。 */
  mailUnset: boolean;
};

export async function runDormantKeyMail(
  opts: {
    now?: Date;
    limit?: number;
    send?: (input: MailInput) => Promise<SendResult>;
    env?: { KEY_ONBOARDING_MAIL?: string };
  } = {},
): Promise<DormantKeyMailResult> {
  const result: DormantKeyMailResult = { enabled: false, candidates: 0, sent: 0, failed: 0, lost: 0, mailUnset: false };
  if (!keyOnboardingMailEnabled(opts.env)) return result;
  result.enabled = true;

  const now = opts.now ?? new Date();
  const limit = Math.min(KEY_ONBOARDING_MAIL_MAX_PER_RUN, Math.max(1, opts.limit ?? KEY_ONBOARDING_MAIL_MAX_PER_RUN));
  const send = opts.send ?? ((input: MailInput) => sendMail(input));

  const candidates = await findCandidates(now, limit);
  result.candidates = candidates.length;

  for (const c of candidates) {
    if (!(await claim(c.owner_id, c.api_key_id))) {
      result.lost += 1;
      continue;
    }
    const mail = buildDormantKeyMail({ keyName: c.key_name, keyCreatedAt: new Date(c.key_created_at) });
    let outcome: SendResult;
    try {
      outcome = await send({
        to: c.email,
        subject: mail.subject,
        text: mail.text,
        replyTo: SUPPORT_EMAIL,
        headers: { "List-Unsubscribe": `<mailto:${SUPPORT_EMAIL}?subject=stop>` },
      });
    } catch (error) {
      // 投げた時は届いたか分からない。下の mail_timeout と同じく、送らない側に倒す。
      outcome = { sent: false, error: "mail_timeout" };
      logServerErrorSafe("key-onboarding-mail", error);
    }
    if ("sent" in outcome && outcome.sent) {
      try {
        await markSent(c.owner_id, outcome.id, now);
      } catch (error) {
        // 行は sent_at NULL のまま残る（二重送信にはならない）。気づけるように記録だけ残して続ける。
        logServerErrorSafe("key-onboarding-mail.mark_sent", error);
      }
      result.sent += 1;
      continue;
    }
    // 2026-12-08 点検: mail_timeout は「Resend が受け付けたか不明」。行を消すと翌日もう1通届き得るので、
    // 行を残して二度と送らない（1人1通を優先）。はっきり失敗した時だけ消して次回に回す。
    if (!("skipped" in outcome) && outcome.error === "mail_timeout") {
      result.failed += 1;
      logServerErrorSafe("key-onboarding-mail", new Error("send_unknown: mail_timeout (row kept, no retry)"));
      continue;
    }
    await release(c.owner_id);
    if ("skipped" in outcome) {
      result.mailUnset = true;
      break;
    }
    result.failed += 1;
    logServerErrorSafe("key-onboarding-mail", new Error(`send_failed: ${outcome.error}`));
  }
  return result;
}
