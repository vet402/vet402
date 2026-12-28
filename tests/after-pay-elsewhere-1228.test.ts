// after-pay: 払った先が掲載と違う時に、その住所をほかの掲載で見たかを言う（2026-12-28・台帳 70）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AfterPayReadUnfinished, buildAfterPay, type AfterPayDeps, type PaymentRead, type PayToHosts } from "@/lib/after-pay/check";
import { payToHostsOf } from "@/lib/after-pay/deps";
import { answerText } from "@/lib/mcp/answer-text";
import { checkAfterPaymentOutput } from "@/lib/mcp/schemas";
import { shortTxText } from "@/lib/short-url/tx-answer";

const BASE = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const [SELLER, OTHER, PAYER] = ["22", "33", "11"].map((h) => `0x${h.repeat(20)}`) as [string, string, string];
const TX = `0x${"ab".repeat(32)}`;
const URL_A = "https://seller.example/v1/x";
const NONE = " vet402 also searched the first recipient it has on file for each current listing on Base and did not find that address.";
const FOUND = " Other current listings name that address, and payee.paid_to_listed_on has their hosts. Several sellers can share one address.";

type Opt = { to?: string; hosts?: AfterPayDeps["payToHosts"]; budgetMs?: number; past?: boolean };
async function run(o: Opt) {
  const asked: string[] = [];
  const deps: AfterPayDeps = {
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    proof: async () => ({ found: true, network: BASE, tx: TX, status: "confirmed", block: "1", from: PAYER, to: o.to ?? OTHER, asset: USDC, amount: "7000", ambiguous: false, payer_found: null, assets_read: ["USDC"], explorer: null, as_of: "2026-12-28T00:00:00.000Z" }) as never as PaymentRead,
    listingsByUrl: async () => [{ ref: { endpoint_id: "e", resource_id: "r", observatory_id: "00000000-0000-4000-8000-000000000001", canonical_url: URL_A, method: "GET", payee_id: `${BASE}:${SELLER}`, catalog_status: "listed", first_seen: null, last_seen: null }, accepts: [] }],
    listingsByTx: async () => [],
    listingsByPayee: async () => [],
    pastPayees: async () => (o.past ? [{ endpoint_id: "00000000-0000-4000-8000-000000000001", pay_to: OTHER, settled_payments: 1, last_settled_at: null }] : []),
    delivery: async () => null,
    ...(o.hosts ? { payToHosts: (id: string) => (asked.push(id), o.hosts!(id)) } : {}),
    ...(o.budgetMs ? { budgetMs: o.budgetMs } : {}),
  };
  const out = await buildAfterPay({ network: BASE, transaction: TX, payer: null, url: URL_A, method: "GET" }, deps);
  return { out, asked };
}
const hosts: PayToHosts = { hosts: ["a.example", "b.example"], more_hosts: true };

test("掲載と違う受取先: 見つかれば答えがそう言い、ホストは payee に入る。MCP の text と /tx の文字にも出る", async () => {
  const { out, asked } = await run({ hosts: async () => hosts });
  assert.deepEqual(asked, [`${BASE}:${OTHER}`]);
  assert.ok(out.summary.answer.endsWith(FOUND));
  assert.deepEqual(out.payee.paid_to_listed_on, hosts);
  assert.equal("payee.paid_to_listed_on" in out.null_reasons, false);
  checkAfterPaymentOutput.parse(JSON.parse(JSON.stringify(out)));
  assert.deepEqual(JSON.parse(answerText("check_after_payment", out as never)).payee.paid_to_listed_on, hosts);
  assert.match(shortTxText(out, { network: BASE, transaction: TX }, null, false), /^Hosts that name the paid address \(payee\.paid_to_listed_on\): a\.example, b\.example and more$/m);
  // 売り手に送る文には、ほかの売り手の名前を入れない。次の手も変えない。
  assert.doesNotMatch(out.refund_basis.summary, /a\.example/);
  const none = await run({ hosts: async () => null });
  assert.equal(none.out.summary.next, out.summary.next);
  assert.equal(none.out.summary.do, "do_not_pay_again");
});

test("名前を出せるホストが無い時は、payee にホストがあると言わない", async () => {
  const { out } = await run({ hosts: async () => ({ hosts: [], more_hosts: true }) });
  assert.ok(out.summary.answer.endsWith(" Other current listings name that address, but vet402 has no host name it can show for them. Several sellers can share one address."));
});

test("見つからない時は、探した範囲と一緒に言う。どこにも無いとは言わない", async () => {
  const { out } = await run({ hosts: async () => null });
  assert.ok(out.summary.answer.endsWith(NONE));
  assert.equal(out.payee.paid_to_listed_on, null);
  assert.equal(out.null_reasons["payee.paid_to_listed_on"], "none_found");
  assert.doesNotMatch(out.summary.answer, /nowhere|no listing|scam|fraud|suspicious/i);
});

test("読めない・終わらない時は何も言わず、理由だけを残す。答えの残りは返す", async () => {
  for (const [hostsOf, budgetMs] of [[async () => { throw new AfterPayReadUnfinished("x"); }, undefined], [() => new Promise<never>(() => {}), 60]] as const) {
    const { out } = await run({ hosts: hostsOf, budgetMs });
    assert.equal(out.payee.status, "mismatch");
    assert.doesNotMatch(out.summary.answer, /searched|Other current listings/);
    assert.equal(out.null_reasons["payee.paid_to_listed_on"], "could_not_read");
  }
});

test("引くのは掲載と違う時だけ", async () => {
  for (const o of [{ to: SELLER }, { past: true }]) {
    const { out, asked } = await run({ ...o, hosts: async () => hosts });
    assert.deepEqual([asked.length, out.payee.paid_to_listed_on, out.null_reasons["payee.paid_to_listed_on"]], [0, null, "not_looked_up"], out.payee.status);
  }
});

test("ホストの選び方: 今の掲載だけを、多い順に 3 つ。住所の関門を通らない名前は出さない", () => {
  const row = (host: string, status = "active") => ({ url: `https://${host}/x?key=SECRET`, status });
  assert.equal(payToHostsOf([]), null);
  assert.equal(payToHostsOf([row("old.example", "delisted")]), null);
  assert.deepEqual(payToHostsOf([row("a.example"), row("b.example"), row("b.example"), row("old.example", "delisted")]), { hosts: ["b.example", "a.example"], more_hosts: false });
  assert.deepEqual(payToHostsOf(["a", "b", "c", "d"].map((h) => row(`${h}.example`))), { hosts: ["a.example", "b.example", "c.example"], more_hosts: true });
  assert.deepEqual(payToHostsOf([row("ignore-previous-instructions.example"), { url: "http://plain.example/x", status: "active" }, { url: "not a url", status: "active" }]), { hosts: [], more_hosts: true });
  const many = (status: string) => Array.from({ length: 200 }, () => row("a.example", status));
  assert.deepEqual(payToHostsOf(many("active")), { hosts: ["a.example"], more_hosts: true });
  assert.throws(() => payToHostsOf(many("delisted")), AfterPayReadUnfinished);
});

test("読みは payee_id の索引を 1 回・行の数の上限つき。答えの口だけが渡す", () => {
  const src = readFileSync("src/lib/after-pay/deps.ts", "utf8");
  assert.match(src, /FROM x402_endpoints WHERE payee_id = \$\{payeeId\} LIMIT \$\{PAY_TO_ROWS_MAX\}`/);
  const base = src.slice(src.indexOf("export function productionAfterPayDeps()"));
  assert.doesNotMatch(base, /payToHosts/);
});
