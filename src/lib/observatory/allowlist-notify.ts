// ============================================================
// paidChangeNotifyEnabled のとき、watchlistEntries の売り手について x402DelistingEvents を読み、メールと webhook を送る。
// 入口: formatCursor, parseCursor, AllowlistNotifySummary, NOTIFY_RETRY_ATTEMPTS, NOTIFY_RETRY_BASE_MS, setNotifySleepForTests, NOTIFY_RETRY_DEADLINE_MS, dispatchWithRetry, notifyAllowlistChanges。
// 注意: カーソルが無い初回はデータベースの now() から始め、過去の変化は送らない。
// ============================================================
import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import {
  accounts,
  apiKeys,
  indexerCheckpoints,
  watchlistEntries,
  x402DelistingEvents,
  x402Endpoints,
} from "@/lib/db/schema";
import { buildSellerChangeAlertMail } from "@/lib/observatory/seller-change-alert-mail";
import { sendMail, type SendResult } from "@/lib/mail/send";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { sellerHostOfResourceKey } from "@/lib/sellers/host";
import {
  dispatchWebhookEvent,
  webhookTypeForDelistingEvent,
  type WebhookDeliveryResult,
  type WebhookEvent,
} from "@/lib/webhooks";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { toPublicChange, type DelistingEventRow } from "@/lib/observatory/public-change";
import { paidNotifyBlockedForOwner, sellerSelfExclusionForOwner } from "@/lib/observatory/seller-self-exclusion";

const CHECKPOINT_SCOPE = "allowlist-notify";
const MAX_EVENTS_PER_RUN = 500;
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
/** created_at as text with microseconds (a JS Date would cut it to milliseconds). */
const US_TEXT = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

/** Checkpoint is "<created_at, microseconds, UTC>|<id>": the row order, valid even if that row is gone. */
export function formatCursor(atText: string, id: string): string {
  return `${atText}|${id}`;
}

export function parseCursor(raw: string | null): { at: string; id: string } | null {
  if (!raw) return null;
  const [at, id] = raw.split("|");
  if (!at || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(at)) return null;
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return { at, id };
}

export type AllowlistNotifySummary = {
  processed: number;
  dispatched: number;
  cursor: string | null;
  /** 変化の行を書いた時刻（created_at）から送り終えるまでの最大（ミリ秒）。送った行が無ければ null。 */
  maxDeliveryLatencyMs?: number | null;
  /** 送り直しても届かなかった宛先の数。 */
  undelivered?: number;
};

/** 結果を返さない dispatch（試験の偽物）は、届いたとして扱う。 */
type DispatchFn = (
  apiKeyId: string,
  eventType: WebhookEvent,
  payload: unknown,
  options?: { eventId?: string; countFailure?: boolean },
) => Promise<WebhookDeliveryResult[] | void>;

type SendMailFn = (input: Parameters<typeof sendMail>[0]) => Promise<SendResult>;

/** 1 回の実行の中で、届かなかった宛先へ送り直す回数と待ち（指数で伸ばす）。他の行の配信を長く止めない上限。 */
export const NOTIFY_RETRY_ATTEMPTS = 2;
export const NOTIFY_RETRY_BASE_MS = 1_000;

let sleepForTests: ((ms: number) => Promise<void>) | null = null;
export function setNotifySleepForTests(fn: ((ms: number) => Promise<void>) | null): void {
  sleepForTests = fn;
}
const sleep = (ms: number) => (sleepForTests ? sleepForTests(ms) : new Promise<void>((r) => setTimeout(r, ms)));

/** 送り直しを始めてよい締切（cron の maxDuration 300 秒より前に、カーソルを書く時間を残す）。 */
export const NOTIFY_RETRY_DEADLINE_MS = 200_000;

/**
 * 送り、届かなければ 1s・2s 待って送り直す。同じ event id を使うので、受け手は重複を捨てられる（冪等キー）。
 * 送り直しの前の試行は失敗の回数に数えない（最後の試行だけ数える）。締切を過ぎたら送り直さない。
 */
export async function dispatchWithRetry(
  dispatch: DispatchFn,
  apiKeyId: string,
  eventType: WebhookEvent,
  payload: unknown,
  eventId: string,
  canRetry: () => boolean = () => true,
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= NOTIFY_RETRY_ATTEMPTS || !canRetry();
    const results = (await dispatch(apiKeyId, eventType, payload, { eventId, countFailure: last })) ?? null;
    const delivered = results === null || results.length === 0 || results.some((r) => r.ok);
    if (delivered || last) return delivered;
    await sleep(NOTIFY_RETRY_BASE_MS * 2 ** attempt);
  }
}

/** Sends one change mail with the same retry steps as the webhook. An unset mail provider counts as done. */
export async function mailWithRetry(
  mail: SendMailFn,
  message: Parameters<SendMailFn>[0],
  canRetry: () => boolean = () => true,
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    let last = attempt >= NOTIFY_RETRY_ATTEMPTS || !canRetry();
    let error: unknown;
    try {
      const outcome = await mail(message);
      if (!outcome || "skipped" in outcome || outcome.sent) return true;
      error = new Error(outcome.error);
      // 4xx（処理中の 409 と 429 を除く）は、送り直しても同じ答えになる。
      if (/^resend_http_4(?!09|29)\d\d$/.test(outcome.error)) last = true;
    } catch (thrown) {
      error = thrown;
    }
    if (last) {
      logServerErrorSafe("allowlist_notify_mail", error);
      return false;
    }
    await sleep(NOTIFY_RETRY_BASE_MS * 2 ** attempt);
  }
}

async function readCheckpoint(): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db
    .select({ lastCursor: indexerCheckpoints.lastCursor })
    .from(indexerCheckpoints)
    .where(eq(indexerCheckpoints.scope, CHECKPOINT_SCOPE))
    .limit(1);
  return row?.lastCursor ?? null;
}

async function writeCheckpoint(cursor: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db
    .insert(indexerCheckpoints)
    .values({ scope: CHECKPOINT_SCOPE, lastBlock: 0n, lastCursor: cursor })
    .onConflictDoUpdate({
      target: indexerCheckpoints.scope,
      set: { lastCursor: cursor, updatedAt: sql`now()` },
    });
}

export async function notifyAllowlistChanges(
  options: { dispatch?: DispatchFn; sendMail?: SendMailFn } = {},
): Promise<AllowlistNotifySummary> {
  if (!paidChangeNotifyEnabled()) return { processed: 0, dispatched: 0, cursor: null };
  const dispatch = options.dispatch ?? dispatchWebhookEvent;
  const mailFn = options.sendMail ?? sendMail;
  const db = getDb();
  if (!db) return { processed: 0, dispatched: 0, cursor: null };

  try {
    const since = parseCursor(await readCheckpoint());
    if (!since) {
      // First run after the flag is turned on: start from now, so past changes
      // are never sent as if they were new.
      // The database clock, the same clock that stamps created_at, at full precision.
      const nowRows = (await db.execute(
        sql`SELECT to_char(now() AT TIME ZONE 'UTC', ${sql.raw(US_TEXT)}) AS t`,
      )) as unknown;
      const nowRow = (Array.isArray(nowRows) ? nowRows[0] : (nowRows as { rows?: unknown[] }).rows?.[0]) as
        | { t: string }
        | undefined;
      if (!nowRow?.t) return { processed: 0, dispatched: 0, cursor: null };
      const start = formatCursor(nowRow.t, ZERO_UUID);
      await writeCheckpoint(start);
      return { processed: 0, dispatched: 0, cursor: start };
    }
    const events = await db
      .select({
        id: x402DelistingEvents.id,
        endpointId: x402DelistingEvents.endpointId,
        eventType: x402DelistingEvents.eventType,
        detectedOn: x402DelistingEvents.detectedOn,
        prevValue: x402DelistingEvents.prevValue,
        newValue: x402DelistingEvents.newValue,
        createdAt: x402DelistingEvents.createdAt,
        createdAtText: sql<string>`to_char(${x402DelistingEvents.createdAt} AT TIME ZONE 'UTC', ${sql.raw(US_TEXT)})`,
        resourceKey: x402Endpoints.resourceKey,
        endpointStatus: x402Endpoints.status,
      })
      .from(x402DelistingEvents)
      .innerJoin(x402Endpoints, eq(x402DelistingEvents.endpointId, x402Endpoints.id))
      .where(
        sql`(${x402DelistingEvents.createdAt}, ${x402DelistingEvents.id}) > (${since.at}::timestamptz, ${since.id}::uuid)`,
      )
      .orderBy(x402DelistingEvents.createdAt, x402DelistingEvents.id)
      .limit(MAX_EVENTS_PER_RUN);

    const committed = events.filter((e) => e.createdAt && e.createdAt <= new Date());
    if (committed.length === 0) return { processed: 0, dispatched: 0, cursor: formatCursor(since.at, since.id) };

    const runStartedAt = Date.now();
    let dispatched = 0;
    let undelivered = 0;
    let maxDeliveryLatencyMs: number | null = null;
    let cursor = formatCursor(since.at, since.id);
    for (const ev of committed) {
      const hookType = webhookTypeForDelistingEvent(ev.eventType);
      if (!hookType) {
        cursor = formatCursor(ev.createdAtText, ev.id);
        await writeCheckpoint(cursor);
        continue;
      }
      const row: DelistingEventRow = {
        id: ev.id,
        endpointId: ev.endpointId,
        eventType: ev.eventType,
        detectedOn: ev.detectedOn,
        prevValue: ev.prevValue,
        newValue: ev.newValue,
        createdAt: ev.createdAt,
        resourceKey: ev.resourceKey,
        endpointStatus: ev.endpointStatus,
      };
      const payload = toPublicChange(row);
      if (!payload) {
        cursor = formatCursor(ev.createdAtText, ev.id);
        await writeCheckpoint(cursor);
        continue;
      }
      const sellerHost = sellerHostOfResourceKey(ev.resourceKey);

      const watches = await db
        .select({
          apiKeyId: watchlistEntries.apiKeyId,
          userId: apiKeys.userId,
          keyId: apiKeys.id,
          ownerEmail: accounts.email,
        })
        .from(watchlistEntries)
        .innerJoin(apiKeys, eq(watchlistEntries.apiKeyId, apiKeys.id))
        .leftJoin(accounts, eq(apiKeys.userId, accounts.id))
        .where(
          and(
            eq(watchlistEntries.targetType, "seller"),
            eq(watchlistEntries.target, sellerHost),
            eq(watchlistEntries.active, true),
            isNull(apiKeys.revokedAt),
          ),
        );

      for (const w of watches) {
        const ownerId = w.userId ?? w.keyId;
        if (await paidNotifyBlockedForOwner(ownerId)) continue;
        if (await sellerSelfExclusionForOwner(ownerId, sellerHost)) continue;
        if (w.ownerEmail) {
          const mail = buildSellerChangeAlertMail(payload);
          const mailed = await mailWithRetry(
            mailFn,
            { to: w.ownerEmail, subject: mail.subject, text: mail.text, idempotencyKey: `evt_${ev.id}/${w.apiKeyId}` },
            () => Date.now() - runStartedAt < NOTIFY_RETRY_DEADLINE_MS,
          );
          if (!mailed) undelivered++;
        }
        const ok = await dispatchWithRetry(
          dispatch,
          w.apiKeyId,
          hookType,
          payload,
          `evt_${ev.id}`,
          () => Date.now() - runStartedAt < NOTIFY_RETRY_DEADLINE_MS,
        );
        if (!ok) {
          undelivered++;
          continue;
        }
        dispatched++;
        if (ev.createdAt) {
          const lag = Date.now() - ev.createdAt.getTime();
          maxDeliveryLatencyMs = maxDeliveryLatencyMs === null ? lag : Math.max(maxDeliveryLatencyMs, lag);
        }
      }
      cursor = formatCursor(ev.createdAtText, ev.id);
      await writeCheckpoint(cursor);
    }

    return { processed: committed.length, dispatched, cursor, maxDeliveryLatencyMs, undelivered };
  } catch (error) {
    if (isMissingSchemaError(error)) return { processed: 0, dispatched: 0, cursor: null };
    throw error;
  }
}