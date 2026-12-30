// ============================================================
// /blog/settle-watch-delivery の日付と件数を、公開の日に取り直す。読むだけで、払わない・署名しない・鍵は要らない。
//
//   npx tsx scripts/settle-watch-refresh.ts [--dry]
//
// 読む物: vet402 の delivery/sellers.json（全部の頁）、settlewatch.com の api.exa.ai の頁と payouts.json、
//         payouts.json が大文字小文字を落とした住所は、売り手の site の /.well-known/x402-payto.json。
// 書き換える物: samples.ts の SETTLE_WATCH_SAMPLE。頁の行が 1 of 1 でない、住所が 1 つでも合わない時は、
// 本文の言い分が変わるので、何も書かずに止まる。
// ============================================================
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SAMPLES = "src/lib/answers/samples.ts";
const FEED = "https://vet402.com/api/v1/delivery/sellers.json";
const SELLER_PAGE = "https://settlewatch.com/seller/api.exa.ai.html";
const PAYOUTS = "https://settlewatch.com/payouts.json";

export type FeedRow = { url: string; paid_attempts_30d: number; last_delivered_at_30d: string | null; last_delivered_pay_to_30d: string | null };
export type PayoutHost = { host: string; proofs: { source: string; address: string }[] };
export type Match = { host: string; paid: string; result: "same" | "differs" | "case_unknown" };
type Values = { readAt: string; feedRows: number; oneAttemptRows: number; lastDelivered: string; matchedHosts: number };

/** /contents の行の、vet402 の欄。 */
export function contentsRow(html: string): { counts: string; lastDelivered: string } {
  const row = html.split("<tr>").find((r) => r.includes("<code>/contents</code>")) ?? "";
  const m = /delivered (\d+ of \d+ paid calls?)\b.*?last delivered (\d{4}-\d{2}-\d{2})/s.exec(row.replace(/<[^>]+>/g, " "));
  if (!m) throw new Error("the /contents row was not found on the Settle Watch page");
  return { counts: m[1]!, lastDelivered: m[2]! };
}

/** DNS か site で公開された住所と、同じ host の最新の届いた購入の受取先。署名の無い manifest は数えない。 */
export function matchHosts(rows: readonly FeedRow[], hosts: readonly PayoutHost[]): Match[] {
  const newest = new Map<string, FeedRow>();
  for (const r of rows) {
    if (!r.last_delivered_at_30d) continue;
    const host = new URL(r.url).hostname;
    if (r.last_delivered_at_30d > (newest.get(host)?.last_delivered_at_30d ?? "")) newest.set(host, r);
  }
  return hosts.flatMap(({ host, proofs }) => {
    const published = proofs.filter((p) => p.source === "dns" || p.source === "site").map((p) => p.address);
    const latest = newest.get(host.toLowerCase());
    if (published.length === 0 || !latest) return [];
    const paid = latest.last_delivered_pay_to_30d;
    // 受取先の無い購入を飛ばすと、古い行の一致を最新の一致と言ってしまう。
    if (!paid) return [{ host, paid: "", result: "differs" }];
    const same = published.some((a) => a === paid || (paid.startsWith("0x") && a.toLowerCase() === paid.toLowerCase()));
    // EVM の外の住所は大文字小文字で別の物になる。小文字だけ同じなら、元の file で確かめる。
    const folded = published.some((a) => a.toLowerCase() === paid.toLowerCase());
    return [{ host, paid, result: same ? "same" : folded ? "case_unknown" : "differs" }];
  });
}

export function rewriteSettleWatch(src: string, v: Values): string {
  const at = src.indexOf("export const SETTLE_WATCH_SAMPLE");
  const end = src.indexOf("} as const;", at);
  if (at < 0 || end < 0) throw new Error("SETTLE_WATCH_SAMPLE not found");
  let block = src.slice(at, end);
  for (const [key, value] of Object.entries(v)) {
    const line = new RegExp(`^( {2}${key}: ).*,$`, "m");
    if (!line.test(block)) throw new Error(`${key}: line not found`);
    block = block.replace(line, (_, head: string) => `${head}${JSON.stringify(value)},`);
  }
  return src.slice(0, at) + block + src.slice(end);
}

async function read(url: string): Promise<Response> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (res.status !== 200) throw new Error(`HTTP ${res.status} from ${url}`);
  return res;
}

async function main(dry: boolean): Promise<void> {
  const readAt = `${new Date().toISOString().slice(0, 16)}Z`;
  const rows: FeedRow[] = [];
  let total = 0;
  for (let cursor: string | null = ""; cursor !== null; ) {
    const page = await (await read(cursor ? `${FEED}?cursor=${encodeURIComponent(cursor)}` : FEED)).json();
    rows.push(...page.rows);
    total = page.total_rows;
    cursor = page.next_cursor ?? null;
  }
  if (rows.length === 0 || rows.length !== total) throw new Error(`read ${rows.length} rows, the feed says ${total}`);

  const { counts, lastDelivered } = contentsRow(await (await read(SELLER_PAGE)).text());
  if (counts !== "1 of 1 paid call") throw new Error(`the /contents row says ${counts}. The post uses 1 of 1 as its example`);

  const matches = matchHosts(rows, (await (await read(PAYOUTS)).json()).hosts);
  for (const m of matches) {
    if (m.result === "case_unknown" && (await (await read(`https://${m.host}/.well-known/x402-payto.json`)).text()).includes(`"${m.paid}"`)) m.result = "same";
  }
  const off = matches.filter((m) => m.result !== "same");
  if (matches.length === 0 || off.length > 0) throw new Error(`addresses to look at by hand: ${JSON.stringify(off)}. Nothing was written`);

  const values = { readAt, feedRows: rows.length, oneAttemptRows: rows.filter((r) => r.paid_attempts_30d === 1).length, lastDelivered, matchedHosts: matches.length };
  console.log(JSON.stringify(values));
  if (!dry) writeFileSync(SAMPLES, rewriteSettleWatch(readFileSync(SAMPLES, "utf8"), values));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.includes("--dry")).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
