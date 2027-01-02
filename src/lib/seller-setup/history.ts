import { sql } from "drizzle-orm";
import { canonicalNetworkId, toCaip2 } from "@/lib/observatory/chains";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { isDelivered } from "@/lib/observatory/delivery";
import { getDb } from "@/lib/db/client";
import { endpointHash, resourceId } from "@/lib/ids/canonical";
import { rowsOf } from "@/lib/settlements/upsert";
import type { Offer } from "@/lib/seller-setup/plan";
import type { GatherHistory } from "@/lib/seller-setup/gather";

/** l0-probe.ts keeps the first four options of a 402 in `offered`. Four may be a cut list. */
const OFFERED_CUT = 4;

/** What one record says about the offers now: the same, other ones, or nothing that decides it. */
export type Seen = "same" | "other" | "unknown";

const fold = (id: string): string => (/^0x/i.test(id) ? id.toLowerCase() : id);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : null);

function keyOf(o: { network: string; asset: string; pay_to: string; amount: string }): string {
  return JSON.stringify([canonicalNetworkId(o.network) ?? o.network, fold(o.asset), fold(o.pay_to), o.amount]);
}

/** One option as a 402 or a probe row writes it. Null when a field is missing. */
function keyOfRow(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  const [network, asset, pay_to, amount] = [str(r.network), str(r.asset), str(r.payTo), str(r.amount ?? r.maxAmountRequired)];
  return network && asset && pay_to && amount ? keyOf({ network, asset, pay_to, amount }) : null;
}

/** `cut`: the record may hold only some of the options, so it can show other offers but not that these are all of them. */
export function seenIn(rows: unknown, current: ReadonlySet<string>, cut: boolean): Seen {
  if (!Array.isArray(rows) || rows.length === 0) return "unknown";
  const keys = rows.map(keyOfRow);
  if (keys.some((k) => k !== null && !current.has(k))) return "other";
  if (keys.includes(null)) return "unknown";
  if (cut) return "unknown";
  return new Set(keys).size === current.size ? "same" : "other";
}

/** The first record of the current offers after the last record of other ones. Null when there is none. */
export function changedAt(records: readonly { at_ms: number; seen: Seen }[]): number | null {
  let first: number | null = null;
  // Of two records of one moment, the one with other offers counts last, so an older purchase does not count by luck.
  const late = (s: Seen) => (s === "other" ? 1 : 0);
  for (const r of [...records].sort((a, b) => a.at_ms - b.at_ms || late(a.seen) - late(b.seen))) {
    if (r.seen === "other") first = null;
    else if (r.seen === "same") first ??= r.at_ms;
  }
  return first;
}

type Row = {
  purchase: Record<string, unknown> | null;
  probes: { at: string; offered: unknown; matched: unknown }[];
  challenges: { at: string; accepts: unknown }[];
};

/**
 * What vet402 already holds about one URL (with its query) and method. One statement, because production has no session.
 * One URL can have several rows in x402_endpoints, for example after its wallet changed. All of them count.
 */
export async function readSellerSetupHistory(url: string, method: string, offers: readonly Offer[] | null): Promise<GatherHistory> {
  try {
    const db = getDb();
    if (!db) return "unread";
    const raw = await db.execute(sql`
      WITH ep AS (
        SELECT id FROM x402_endpoints
        WHERE endpoint_hash = ${endpointHash(url)} AND resource_id = ${resourceId(method, url)}
      )
      SELECT
        (SELECT to_jsonb(b) FROM (
          SELECT p.network, p.asset, p.pay_to, p.status, p.http_status_paid, p.payload_non_empty, p.attempted_at AS at,
                 (p.raw_response_meta #>> '{asyncResult,delivered}') = 'true' AS async_delivered
          FROM x402_l1_purchases p
          WHERE p.endpoint_id IN (SELECT id FROM ep)
            AND ${sql.raw(publicPurchaseVisible("p"))}
            -- A row without a network was never signed. The other statuses are not settled or refused yet, or paid nobody.
            AND p.network IS NOT NULL
            AND p.status NOT IN ('settle_claimed', 'settle_claimed_unverifiable', 'payto_operator_self')
          ORDER BY p.attempted_at DESC, p.id DESC LIMIT 1
        ) b) AS purchase,
        (SELECT coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) FROM (
          SELECT p.probed_at AS at, p.raw_response_meta->'offered' AS offered, p.raw_response_meta->'matched' AS matched
          FROM x402_l0_probes p
          WHERE p.endpoint_id IN (SELECT id FROM ep)
        ) l) AS probes,
        (SELECT coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) FROM (
          SELECT p.attempted_at AS at, p.challenge_402->'accepts' AS accepts
          FROM x402_l1_purchases p
          WHERE p.endpoint_id IN (SELECT id FROM ep)
            AND ${sql.raw(publicPurchaseVisible("p"))}
            AND p.challenge_402 IS NOT NULL
        ) c) AS challenges
    `);
    const row = rowsOf<Row>(raw)[0];
    if (!row) return "unread";

    const b = row.purchase;
    const [network, asset, payTo] = [str(b?.network), str(b?.asset), str(b?.pay_to)];
    const test_buy = b === null ? null : !network || !asset || !payTo ? "unread" : {
      network: toCaip2(network) ?? network,
      asset,
      pay_to: payTo,
      delivered: isDelivered({
        status: String(b.status),
        httpStatusPaid: typeof b.http_status_paid === "number" ? b.http_status_paid : null,
        payloadNonEmpty: typeof b.payload_non_empty === "boolean" ? b.payload_non_empty : null,
        asyncResultDelivered: b.async_delivered === true,
      }),
      bought_at_ms: Date.parse(String(b.at)),
    };

    const current = new Set((offers ?? []).map(keyOf));
    const records = [
      ...row.probes.map((p) => ({
        at_ms: Date.parse(p.at),
        seen: Array.isArray(p.offered)
          ? seenIn(p.offered, current, p.offered.length >= OFFERED_CUT)
          // `matched` is one option of the 402. It shows all of them only when there is one now.
          : seenIn(p.matched ? [p.matched] : null, current, current.size !== 1),
      })),
      // A purchase reads the 402 before it pays, so what it saw is older than the purchase.
      ...row.challenges.map((c) => ({ at_ms: Date.parse(c.at) - 1, seen: seenIn(c.accepts, current, false) })),
    ];
    return { test_buy, terms_changed_at_ms: changedAt(records) };
  } catch {
    return "unread";
  }
}
