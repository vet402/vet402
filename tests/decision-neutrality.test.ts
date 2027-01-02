// WO-13: the ALLOW / WARN / BLOCK formula is the same for every chain and facilitator.
//
// What this file holds the code to:
//   1. A row is sorted the same way on every network (a differential test over many rows and networks),
//      with one named exception, BASE_ONLY_SELLER_SIDE_400_422 below.
//   2. The files on the path from a purchase row to the recommendation (CHECKED_FILES: the window SQL, the row
//      classifier, heldReasonOf, the facts, the formula, decide.ts) name a network only on the lines listed in
//      NETWORK_LINES. Each line has a kind and a reason. A new line, a changed line or a second "seller-side"
//      line fails the test.
//   3. The tables of vet402's own per-network history (when vet402 began sending the declared query, when its
//      payer wallet was empty, which wallet history it can rebuild) are pinned, and the checks that read them
//      (isQueryNotSent, payerFundsAtSigning) follow them and nothing else.
//   4. decide.ts passes the facts to decidePayer and returns its recommendation as is.
//
// The one exception (owner decision, 2026-11-29): on Base only, a settled payment answered with 400 or 422 that
// names an input error counts on the seller's side (S1-1, fix-modes.ts isSettledSellerFixableInput). On other
// networks the same row stays held. The reason is evidence, not the network: vet402 has the S1-1 evidence
// (a) to (e) only for Base rows, and it is not extending the rule to other networks for now.
import { withPayToSanctionsBlock } from "@/lib/decision/payto-sanctions-enforce";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { BASE_USDC_ADDRESS, classifySellerRow, isQueryNotSent, type SellerRowFacts } from "@/lib/sellers/fix-modes";
import { usdcAssetForNetwork } from "@/lib/observatory/chains";
import { heldReasonOf, PAYER_UNFUNDED_WINDOWS } from "@/lib/observatory/delivery";
import {
  BASE_DECLARED_QUERY_SINCE,
  BASE_NETWORKS,
  DECLARED_QUERY_RECORD_SINCE,
  OTHER_CHAIN_QUERY_UNSENT_UNTIL,
  TEMPO_QUERY_NETWORKS,
} from "@/lib/observatory/request-query";
import { PAYER_BALANCE_HISTORY, PAYER_FUNDS_GATE_SINCE, payerFundsAtSigning } from "@/lib/observatory/payer-balance-history";

// ---------------------------------------------------------------------------------------------
// 1. Differential: the same row on every network
// ---------------------------------------------------------------------------------------------

/** The named exception. Base gives this mode where every other network gives `held` (settled_then_rejected). */
const BASE_ONLY_SELLER_SIDE_400_422 = {
  name: "BASE_ONLY_SELLER_SIDE_400_422",
  baseModes: ["seller_fixable_input", "seller_fixable_input_once"],
  otherMode: "settled_then_rejected",
  reason:
    "S1-1 needs evidence (a) to (e) that vet402 sent a correct, funded request. vet402 has that evidence only for Base rows, so the rule is not extended to other networks for now.",
} as const;

const NETWORKS = [
  "eip155:8453",
  "base",
  "eip155:42220",
  "eip155:137",
  "eip155:42161",
  "eip155:43114",
  "eip155:56",
  "eip155:5042",
  "eip155:4217",
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  "stellar:pubnet",
  "xrpl:0",
] as const;
const isBase = (n: string) => (BASE_NETWORKS as readonly string[]).includes(n);

// After every per-network history cutoff, so only the formula itself can make networks differ. Before those
// cutoffs rows also differ by network, because vet402's own record differs (the tables pinned in section 3).
const AT = "2026-11-20T12:00:00Z";
const NOW = Date.parse("2026-11-21T12:00:00Z");
const TX = `0x${"c3".repeat(32)}`;
const INPUT_ERROR = `{"detail":[{"type":"missing","loc":["body","query"],"msg":"Field required","input":{}}]}`;

function row(over: Partial<SellerRowFacts>): SellerRowFacts {
  return {
    endpointId: "ep-neutrality",
    status: "settled",
    httpStatusPaid: 400,
    txHash: TX,
    attemptedAt: AT,
    network: "eip155:8453",
    method: "POST",
    meta: { requestBody: "declared", requestBodySha256: "a".repeat(64), requestQuery: "empty", bodyHead: INPUT_ERROR },
    schema: { properties: { input: { properties: { body: { type: "object" } } } } },
    declaredInput: { query: "empty", body: "declared" },
    unpaidStatus: null,
    selection: null,
    verifyReason: null,
    amountUnits: "10000",
    payTo: `0x${"11".repeat(20)}`,
    // vet402 signs USDC on Base and nothing else there, so a Base row always carries this asset.
    asset: BASE_USDC_ADDRESS,
    payer: "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670",
    declaresHeaders: false,
    pathTemplate: false,
    listingMaxTimeoutSeconds: 20,
    payloadNonEmpty: true,
    settlementConfirmed: null,
    ...over,
  };
}

function variants(): SellerRowFacts[] {
  const statuses = [
    "settled",
    "settle_failed",
    "settle_claimed",
    "settle_claim_refuted",
    "settle_claimed_unverifiable",
    "no_402",
    "no_eligible_accept",
    "price_mismatch",
    "payto_mismatch",
    "over_cap",
    "request_error",
  ];
  const codes = [null, 200, 202, 400, 401, 402, 404, 408, 415, 422, 429, 500, 503];
  const metas = [
    { requestBody: "declared", requestBodySha256: "a".repeat(64), requestQuery: "empty", bodyHead: INPUT_ERROR },
    { requestBody: "declared", requestBodySha256: "a".repeat(64), requestQuery: "declared", bodyHead: "bad request" },
    { requestBody: "empty", requestQuery: "empty", bodyHead: INPUT_ERROR },
  ];
  const out: SellerRowFacts[] = [];
  for (const status of statuses)
    for (const httpStatusPaid of codes)
      for (const txHash of [TX, null])
        for (const meta of metas)
          for (const unpaidStatus of [null, 402, 404])
            out.push(row({ status, httpStatusPaid, txHash, meta, unpaidStatus, settlementConfirmed: txHash ? true : null }));
  return out;
}

/** Ids in the real form of each network family, so a branch on the form of an id is also a branch on the network. */
const SHAPES: Record<string, { tx: string; payTo: string; payer: string; asset?: string }> = {
  eip155: { tx: TX, payTo: `0x${"11".repeat(20)}`, payer: "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670" },
  base: { tx: TX, payTo: `0x${"11".repeat(20)}`, payer: "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670" },
  solana: {
    tx: "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW",
    payTo: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    payer: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  },
  stellar: {
    tx: "a".repeat(64),
    payTo: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    payer: "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
    asset: "USDC",
  },
  xrpl: { tx: "A".repeat(64), payTo: "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh", payer: "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe", asset: "RLUSD" },
};

/** The row on another network, with that network's USDC and id forms. */
function onNetwork(r: SellerRowFacts, network: string): SellerRowFacts {
  const shape = SHAPES[network.split(":")[0]!] ?? SHAPES.eip155!;
  return {
    ...r,
    network,
    asset: usdcAssetForNetwork(network) ?? shape.asset ?? r.asset,
    txHash: r.txHash === null ? null : shape.tx,
    payTo: shape.payTo,
    payer: shape.payer,
  };
}

function sorted(r: SellerRowFacts) {
  const c = classifySellerRow(r, { now: NOW, sellerFailureDays: ["2026-11-19"] });
  return {
    bucket: c.bucket,
    mode: c.mode?.key ?? null,
    held: c.held,
    confirmedSeller: c.confirmedSeller,
    money: c.money,
    heldReason: heldReasonOf(r),
  };
}

test("the fixture date is after every per-network history cutoff", () => {
  const cutoffs = [
    BASE_DECLARED_QUERY_SINCE,
    PAYER_FUNDS_GATE_SINCE,
    ...OTHER_CHAIN_QUERY_UNSENT_UNTIL.map((g) => g.until),
    ...PAYER_UNFUNDED_WINDOWS.map((w) => w.until),
  ];
  for (const c of cutoffs) assert.ok(Date.parse(AT) > Date.parse(c), `${AT} must be after ${c}`);
});

test("a row is sorted the same way on every network, except the one named Base rule", () => {
  const rows = variants();
  const reference = "eip155:42220";
  let exceptionSeen = 0;
  const differences: string[] = [];
  for (const r of rows) {
    const want = sorted(onNetwork(r, reference));
    for (const network of NETWORKS) {
      const got = sorted(onNetwork(r, network));
      if (JSON.stringify(got) === JSON.stringify(want)) continue;
      const named =
        isBase(network) &&
        (BASE_ONLY_SELLER_SIDE_400_422.baseModes as readonly (string | null)[]).includes(got.mode) &&
        want.mode === BASE_ONLY_SELLER_SIDE_400_422.otherMode &&
        r.status === "settled" &&
        (r.httpStatusPaid === 400 || r.httpStatusPaid === 422);
      if (named) {
        exceptionSeen++;
        continue;
      }
      differences.push(`${network} ${r.status} ${r.httpStatusPaid} tx=${r.txHash ? "y" : "n"}: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
    }
  }
  assert.deepEqual(differences.slice(0, 10), [], `${differences.length} rows differ by network`);
  // The fixtures reach many outcomes, so the comparison is not between rows that all land in one bucket.
  const modes = new Set(rows.map((r) => sorted(onNetwork(r, reference)).mode));
  const buckets = new Set(rows.map((r) => sorted(onNetwork(r, reference)).bucket));
  assert.ok(modes.size >= 15, `only ${modes.size} modes reached`);
  for (const b of ["seller", "vet402", "unsorted", "delivered"]) assert.ok(buckets.has(b as never), `bucket ${b} not reached`);
  assert.ok(exceptionSeen > 0, `${BASE_ONLY_SELLER_SIDE_400_422.name} is still exercised by the fixtures`);
});

test("the Base rule puts the row on the seller's side on Base and holds it elsewhere", () => {
  const r = row({});
  assert.equal(sorted(onNetwork(r, "eip155:8453")).mode, "seller_fixable_input");
  assert.equal(sorted(onNetwork(r, "eip155:8453")).bucket, "seller");
  for (const network of NETWORKS.filter((n) => !isBase(n))) {
    const s = sorted(onNetwork(r, network));
    assert.equal(s.mode, BASE_ONLY_SELLER_SIDE_400_422.otherMode, network);
    assert.notEqual(s.bucket, "seller", network);
  }
});

// ---------------------------------------------------------------------------------------------
// 2. Static: every line that names a network in the decision path is listed
// ---------------------------------------------------------------------------------------------

type Kind =
  /** The network is stored, typed, copied or passed on. No branch. */
  | "carry"
  /** Reads or normalizes the field (a null check, the CAIP-2 form, a column in SQL). Same for every network. */
  | "shape"
  /** Per-network data shown next to the decision (verified_terms, verified_pay_to_by_network). decidePayer does not read it. */
  | "shown"
  /** A branch that only picks words for a note shown next to the row. It does not change bucket, mode or held. */
  | "wording"
  /**
   * A branch on vet402's own per-network record (its wallet history, what it signs, when it began sending an input).
   * After the cutoffs pinned in section 3, and with vet402 signing USDC only on Base, it does not change how a row is
   * sorted, which the differential test checks.
   * Before them, rows differ by network because vet402's record differs.
   */
  | "vet402-record"
  /** A branch that can put a row on the seller's side on one network only. Exactly one is allowed. */
  | "seller-side";

interface NetworkLine {
  file: string;
  line: string;
  kind: Kind;
  why: string;
  count?: number;
}

const FIX_MODES = "src/lib/sellers/fix-modes.ts";
const DELIVERY = "src/lib/observatory/delivery.ts";
const SELLER_FACTS = "src/lib/decision/seller-facts.ts";
const PURCHASE_INPUT = "src/lib/decision/purchase-input.ts";
const RULES = "src/lib/decision/rules.ts";
const WINDOW_SQL = "src/lib/decision/l1-window-purchases.ts";
const DECIDE = "src/lib/decision/decide.ts";

const NETWORK_LINES: readonly NetworkLine[] = [
  // fix-modes.ts: imports, the row type and copies of the field
  { file: FIX_MODES, line: "BASE_DECLARED_QUERY_SINCE,", kind: "carry", why: "import of vet402's query cutoff" },
  { file: FIX_MODES, line: "BASE_NETWORKS,", kind: "carry", why: "import of the Base network ids" },
  { file: FIX_MODES, line: "export { BASE_DECLARED_QUERY_SINCE };", kind: "carry", why: "re-export" },
  {
    file: FIX_MODES,
    line: 'export const BASE_USDC_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";',
    kind: "carry",
    why: "the asset vet402 signs on Base",
  },
  { file: FIX_MODES, line: "network: string | null;", kind: "carry", why: "row and input types", count: 2 },
  { file: FIX_MODES, line: "network: r.network,", kind: "carry", why: "copies the field into the shared input", count: 2 },
  {
    file: FIX_MODES,
    line: "? payerFundsAtSigning({ network: r.network, payer: r.payer ?? null, attemptedAt: r.attemptedAt, amountUnits: r.amountUnits ?? null })",
    kind: "vet402-record",
    why: "funds (c): vet402's wallet history is rebuilt for Base only. Before PAYER_FUNDS_GATE_SINCE only a Base row can be shown funded. After it every network is funded",
  },
  { file: FIX_MODES, line: 'clip(a.network, 40) ?? "network ?",', kind: "carry", why: "shows the accept's network as text" },
  {
    file: FIX_MODES,
    line: `what: "vet402 signs the exact scheme for USDC on Base mainnet and no other. The 402 offered none of those (for example a different scheme such as upto, another asset or another network), so vet402 did not pay. This is a limit of vet402's buyer.",`,
    kind: "wording",
    why: "text of the no_accept mode",
  },
  // fix-modes.ts: branches
  {
    file: FIX_MODES,
    line: 'const isBaseNetwork = (n: string | null | undefined) => (BASE_NETWORKS as readonly string[]).includes(n ?? "");',
    kind: "vet402-record",
    why: "helper for the Base USDC terms check below",
  },
  {
    file: FIX_MODES,
    line: "if (isBaseNetwork(r.network)) return r.asset.toLowerCase() === BASE_USDC_ADDRESS.toLowerCase();",
    kind: "vet402-record",
    why: "terms (b): on Base vet402 signs USDC only. A failed check leaves the row unsorted, never on the seller's side",
  },
  {
    file: FIX_MODES,
    line: 'if (!(BASE_NETWORKS as readonly string[]).includes(r.network ?? "")) return null;',
    kind: "wording",
    why: "optionalQueryNote: a note about vet402's Base query cutoff",
  },
  {
    file: FIX_MODES,
    line: "if (!(Date.parse(r.attemptedAt) < Date.parse(BASE_DECLARED_QUERY_SINCE))) return null;",
    kind: "wording",
    why: "optionalQueryNote: same note",
  },
  {
    file: FIX_MODES,
    line: 'const usdc = isBaseNetwork(r.network) && (r.asset ?? "").toLowerCase() === BASE_USDC_ADDRESS.toLowerCase();',
    kind: "wording",
    why: "paidEvidenceLines and observed402Line: print the amount as USDC",
    count: 2,
  },
  {
    file: FIX_MODES,
    line: 'if (r.network !== "eip155:8453") return false;',
    kind: "seller-side",
    why: `${BASE_ONLY_SELLER_SIDE_400_422.name}: ${BASE_ONLY_SELLER_SIDE_400_422.reason}`,
  },
  // delivery.ts heldReasonOf
  {
    file: DELIVERY,
    line: 'if (!w.networks.includes(row.network ?? "")) continue;',
    kind: "vet402-record",
    why: "PAYER_UNFUNDED_WINDOWS: vet402's payer wallet was empty on that network. The row goes to vet402's side",
  },
  { file: DELIVERY, line: "export const PAYER_UNFUNDED_WINDOWS: readonly { networks: readonly string[]; from: string; until: string }[] = [", kind: "vet402-record", why: "the unfunded-wallet table, pinned in section 3" },
  { file: DELIVERY, line: '{ networks: ["eip155:8453", "base"], from: "2026-09-13T00:00:00Z", until: "2026-09-15T23:49:00Z" },', kind: "vet402-record", why: "its one row, pinned in section 3" },
  { file: DELIVERY, line: "network: string | null;", kind: "carry", why: "row type" },
  {
    file: DELIVERY,
    line: "if (!/^[A-Za-z0-9:_-]+$/.test(v)) throw new Error(`delivery: unexpected network literal ${JSON.stringify(v)}`);",
    kind: "shape",
    why: "rejects an unsafe literal before it goes into SQL",
  },
  {
    file: DELIVERY,
    line: "return `(${p}network IN (${sqlStringList(w.networks)}) AND ${p}attempted_at >= '${w.from}'::timestamptz AND ${p}attempted_at < '${w.until}'::timestamptz)`;",
    kind: "vet402-record",
    why: "the SQL form of PAYER_UNFUNDED_WINDOWS",
  },
  // seller-facts.ts
  { file: SELLER_FACTS, line: "network: p.network,", kind: "carry", why: "copies the field into the row facts", count: 2 },
  { file: SELLER_FACTS, line: "network: ep.network,", kind: "carry", why: "copies the listing's network", count: 2 },
  // 2026-12-21: 宣言した例のクエリの依頼行。network は等しいかだけを見る（どの鎖でも同じ規則・分岐なし）。
  { file: SELLER_FACTS, line: "'network', s.network,", kind: "shape", why: "reads the retest candidate network for equality with the listing" },
  { file: SELLER_FACTS, line: "AND s.network = x402_endpoints.network", kind: "shape", why: "retest example-query siblings must share the listing network; equality only, the same on every network" },
  { file: SELLER_FACTS, line: "network: row.network === null || row.network === undefined ? null : String(row.network),", kind: "shape", why: "reads the retest candidate network column" },
  // 2026-11-30 A-L9: payTo の変化は、verified_pay_to_by_network と同じく鎖ごとに比べる（どの鎖でも同じ規則・分岐なし）。
  { file: SELLER_FACTS, line: "SELECT jsonb_agg(jsonb_build_object('payTo', o->>'payTo', 'network', o->>'network'))", kind: "shape", count: 2, why: "reads the payTo of each offer with the chain it is on, from passing probes, once for this listing and once for the sibling whose L0 it uses" },
  { file: SELLER_FACTS, line: "const deliveredPayTos = verifiedPayToByNetworkOf(rowsOf<Record<string, unknown>>(verifiedPayToRows), Number.POSITIVE_INFINITY);", kind: "shape", why: "the same delivered payTo list as verified_pay_to_by_network, before the cap of the answer; the same on every network" },
  { file: SELLER_FACTS, line: "const paytoPreview = paytoChangeSignalsOf(probes, deliveredPayTos, verifiedPayeeWallets, ep.network, listedPayTo);", kind: "shape", why: "compares payTo on the listing's chain, as verified_pay_to_by_network does" },
  { file: SELLER_FACTS, line: "const paytoChange = paytoChangeSignalsOf(probes, deliveredPayTos, verifiedPayeeWallets, ep.network, listedPayTo);", kind: "shape", why: "the same comparison after the verified payee wallets are read" },
  { file: SELLER_FACTS, line: 'import { toCaip2 } from "@/lib/observatory/chains";', kind: "carry", why: "import of the CAIP-2 normalizer" },
  { file: SELLER_FACTS, line: "network: string | null;", kind: "carry", why: "row types", count: 2 },
  { file: PURCHASE_INPUT, line: "network: string | null;", kind: "carry", why: "PurchaseInput field, moved out of seller-facts" },
  { file: SELLER_FACTS, line: "lastSettled && lastSettled.txHash && lastSettled.network", kind: "shape", why: "last_purchase_id needs a network and a tx" },
  { file: SELLER_FACTS, line: "? toPurchaseId(toCaip2(lastSettled.network) ?? lastSettled.network, lastSettled.txHash)", kind: "shape", why: "last_purchase_id in CAIP-2 form" },
  { file: SELLER_FACTS, line: "return d?.txHash && d.network ? toPurchaseId(toCaip2(d.network) ?? d.network, d.txHash) : null;", kind: "shape", why: "purchase id in CAIP-2 form" },
  { file: SELLER_FACTS, line: "verifiedPayToByNetwork?: VerifiedPayTo[];", kind: "shown", why: "type of the shown field" },
  { file: SELLER_FACTS, line: 'const TEMPO_MAINNET_NETWORK = "eip155:4217";', kind: "shown", why: "labels verified_terms as mpp/charge" },
  { file: SELLER_FACTS, line: "const network = str(r.network);", kind: "shape", why: "verifiedTermsOf reads the column" },
  { file: SELLER_FACTS, line: "if (!payTo || !asset || !amount || !/^[0-9]+$/.test(amount) || !network || !at) return null;", kind: "shape", why: "verifiedTermsOf needs every column" },
  { file: SELLER_FACTS, line: "if (/^xrpl:/i.test(toCaip2(network) ?? network)) return null;", kind: "shown", why: "verified_terms is not shown for XRPL, whose ledger rows carry no asset issuer" },
  { file: SELLER_FACTS, line: "purchase_id: tx ? toPurchaseId(toCaip2(network) ?? network, tx) : null,", kind: "shape", why: "purchase id in CAIP-2 form" },
  { file: SELLER_FACTS, line: "network: toCaip2(network) ?? network,", kind: "shape", why: "CAIP-2 form" },
  { file: SELLER_FACTS, line: "export function verifiedPayToByNetworkOf(", kind: "shown", why: "builds verified_pay_to_by_network" },
  { file: SELLER_FACTS, line: "const rawNetwork = str(r.network);", kind: "shape", why: "reads the column" },
  { file: SELLER_FACTS, line: "if (!rawNetwork || !rawPayTo || !at) continue;", kind: "shape", why: "needs every column" },
  { file: SELLER_FACTS, line: "const network = toCaip2(rawNetwork) ?? rawNetwork;", kind: "shape", why: "CAIP-2 form" },
  { file: SELLER_FACTS, line: "if (/^xrpl:/i.test(network)) continue;", kind: "shown", why: "same XRPL rule as verified_terms" },
  { file: SELLER_FACTS, line: "network,", kind: "shown", why: "field of verified_pay_to_by_network" },
  { file: SELLER_FACTS, line: "purchase_id: tx ? toPurchaseId(network, tx) : null,", kind: "shape", why: "purchase id" },
  { file: SELLER_FACTS, line: "const key = `${network}\\u0000${payTo}`;", kind: "shown", why: "one entry per network and pay_to" },
  { file: SELLER_FACTS, line: "coalesce(method, 'GET') AS method, pay_to, network, payee_id, declared_schema,", kind: "shape", why: "SQL column list of the listing" },
  // 2026-12-16: 同じ resource_id の兄弟行の購入を読む。network は等しいかだけを見る（どの鎖でも同じ規則・分岐なし）。
  { file: SELLER_FACTS, line: "WHERE s.resource_id = x402_endpoints.resource_id AND s.network = x402_endpoints.network", kind: "shape", why: "reads purchases of sibling listings with the same resource_id, network and pay_to; equality only, the same on every network" },
  { file: SELLER_FACTS, line: "SELECT tx_hash, pay_to, asset, amount_units, network, attempted_at, endpoint_id, is_mpp FROM (", kind: "shape", why: "SQL column list for verified_terms" },
  { file: SELLER_FACTS, line: "(raw_response_meta->>'protocol' = 'mpp' OR network = ${TEMPO_MAINNET_NETWORK}) AS is_mpp", kind: "shown", why: "labels verified_terms as mpp/charge" },
  { file: SELLER_FACTS, line: "AND pay_to IS NOT NULL AND asset IS NOT NULL AND amount_units IS NOT NULL AND network IS NOT NULL", kind: "shape", why: "verified_terms needs every column" },
  { file: SELLER_FACTS, line: "tx_hash, pay_to, network, attempted_at FROM (", kind: "shown", why: "SQL for verified_pay_to_by_network" },
  { file: SELLER_FACTS, line: "SELECT DISTINCT ON (network, CASE WHEN pay_to ~* '^0x' THEN lower(pay_to) ELSE pay_to END)", kind: "shown", why: "one row per network and pay_to" },
  { file: SELLER_FACTS, line: "tx_hash, pay_to, network, attempted_at::text AS attempted_at, attempted_at AS attempted_ts", kind: "shown", why: "same SQL" },
  { file: SELLER_FACTS, line: "AND pay_to IS NOT NULL AND network IS NOT NULL", kind: "shown", why: "same SQL" },
  { file: SELLER_FACTS, line: "ORDER BY network, CASE WHEN pay_to ~* '^0x' THEN lower(pay_to) ELSE pay_to END, attempted_at DESC, id DESC", kind: "shown", why: "same SQL" },
  { file: SELLER_FACTS, line: "(network IN (${ep.network}::text, ${toCaip2(ep.network) ?? ep.network}::text)", kind: "shape", why: "keeps the newest delivery on the listing's own network inside the row limit; equality only, the same on every network" },
  { file: SELLER_FACTS, line: "AND row_number() OVER (PARTITION BY network ORDER BY attempted_ts DESC, id DESC) = 1) IS TRUE DESC,", kind: "shape", why: "the same ordering, one row per network" },
  { file: SELLER_FACTS, line: "const verifiedPayToByNetwork = verifiedPayToByNetworkOf(rowsOf<Record<string, unknown>>(verifiedPayToRows));", kind: "shown", why: "builds the shown field" },
  { file: SELLER_FACTS, line: "verifiedPayToByNetwork,", kind: "shown", why: "returns the shown field" },
  // 2026-12-24.3: 古い不一致の置き換えは、この掲載と同じ network の購入だけ（等しいかだけを見る。どの鎖でも同じ規則・分岐なし）。
  { file: SELLER_FACTS, line: "listingNetwork?: string | null;", kind: "shape", why: "input field with the listing's network" },
  { file: SELLER_FACTS, line: 'input: Pick<SellerFactsInput, "purchases" | "declaredSchema" | "listingNetwork">,', kind: "carry", why: "type of the input the replacement rule reads" },
  { file: SELLER_FACTS, line: "Boolean(input.listingNetwork) &&", kind: "shape", why: "the replacement rule needs the listing's network" },
  { file: SELLER_FACTS, line: "p.network === input.listingNetwork;", kind: "shape", why: "the newer purchase must be on the listing's network; equality only, the same on every network" },
  { file: SELLER_FACTS, line: "listingNetwork: ep.network ?? null,", kind: "carry", why: "copies the listing's network", count: 3 },
  // l1-window-purchases.ts: the SQL that loads the purchases in the window
  { file: WINDOW_SQL, line: "network: r.network === null || r.network === undefined ? null : String(r.network),", kind: "shape", why: "reads the column" },
  { file: WINDOW_SQL, line: "w.l2_schema, w.tx_hash, w.network,", kind: "shape", why: "SQL column list" },
  { file: WINDOW_SQL, line: "pu.l2_schema, pu.tx_hash, pu.network, pu.amount_units,", kind: "shape", why: "SQL column list" },
  { file: WINDOW_SQL, line: "type ListingNetworkPayTo = string | SQL;", kind: "carry", why: "listing network/pay_to in generated SQL may be literals or column refs" },
  {
    file: WINDOW_SQL,
    line: "export function purchasePayToMatchesListingSql(alias: string, listingPayTo: ListingNetworkPayTo): SQL {",
    kind: "shape",
    why: "purchase row pay_to must match the listing pay_to; equality only, same rule on every network",
  },
  {
    file: WINDOW_SQL,
    line: "export function purchaseNetworkPayToMatchesListingSql(",
    kind: "shape",
    why: "cross-network purchases must match the listing network and pay_to; equality only",
  },
  { file: WINDOW_SQL, line: "listingNetwork: ListingNetworkPayTo,", kind: "carry", why: "parameter type", count: 2 },
  { file: WINDOW_SQL, line: "listingPayTo: ListingNetworkPayTo,", kind: "carry", why: "parameter type", count: 2 },
  {
    file: WINDOW_SQL,
    line: "return sql`${sql.raw(alias)}.network = ${listingNetwork} AND ${purchasePayToMatchesListingSql(alias, listingPayTo)}`;",
    kind: "shape",
    why: "purchase network equals listing network before pay_to is compared; equality only",
  },
  {
    file: WINDOW_SQL,
    line: "return sql`(${purchaseNetworkPayToMatchesListingSql(alias, listingNetwork, listingPayTo)}",
    kind: "shape",
    why: "same network and pay_to match for cross-network purchases",
  },
  { file: WINDOW_SQL, line: "crossNetworkSiblingIds: readonly string[];", kind: "carry", why: "sibling listings on another network" },
  { file: WINDOW_SQL, line: "listingNetwork: string | null;", kind: "carry", why: "listing network for cross-network purchase matching" },
  {
    file: WINDOW_SQL,
    line: "scope.crossNetworkSiblingIds.length > 0 &&",
    kind: "shape",
    why: "optional cross-network sibling scope",
  },
  {
    file: WINDOW_SQL,
    line: 'typeof scope.listingNetwork === "string" &&',
    kind: "shape",
    why: "needs the listing network to match purchase rows",
  },
  {
    file: WINDOW_SQL,
    line: 'scope.listingNetwork !== "" &&',
    kind: "shape",
    why: "needs the listing network to match purchase rows",
  },
  {
    file: WINDOW_SQL,
    line: "sql`(${endpointIdInSql(sql.raw(`${alias}.endpoint_id`), scope.crossNetworkSiblingIds)} AND ${crossListingDeliveredVisiblePurchaseSql(alias, scope.listingNetwork, scope.listingPayTo)})`,",
    kind: "shape",
    why: "cross-network sibling purchases must match listing network and pay_to",
  },
  { file: WINDOW_SQL, line: "crossNetworkSiblingIds?: readonly string[];", kind: "shape", why: "option for cross-network siblings" },
  { file: WINDOW_SQL, line: "listingNetwork?: string | null;", kind: "shape", why: "listing network for cross-network matching" },
  {
    file: WINDOW_SQL,
    line: "const crossNetwork = new Set((opts.crossNetworkSiblingIds ?? []).filter((id) => id !== own && !includeFailures.has(id)));",
    kind: "shape",
    why: "collects cross-network sibling endpoint ids",
  },
  { file: WINDOW_SQL, line: "const crossNetworkSelect =", kind: "shape", why: "UNION branch for cross-network purchases" },
  {
    file: WINDOW_SQL,
    line: "crossNetwork.size === 0 ||",
    kind: "shape",
    why: "skip when no cross-network siblings",
  },
  {
    file: WINDOW_SQL,
    line: 'typeof opts.listingNetwork !== "string" ||',
    kind: "shape",
    why: "needs listing network for cross-network row match",
  },
  {
    file: WINDOW_SQL,
    line: 'opts.listingNetwork === "" ||',
    kind: "shape",
    why: "needs listing network for cross-network row match",
  },
  {
    file: WINDOW_SQL,
    line: "FROM x402_l1_purchases p WHERE ${endpointIdInSql(sql`p.endpoint_id`, [...crossNetwork])}",
    kind: "shape",
    why: "reads purchases recorded under another-network listings",
  },
  {
    file: WINDOW_SQL,
    line: 'AND ${crossListingDeliveredVisiblePurchaseSql("p", opts.listingNetwork, opts.listingPayTo)}',
    kind: "shape",
    why: "only rows on the listing network and pay_to",
  },
  { file: WINDOW_SQL, line: "${crossNetworkSelect}", kind: "shape", why: "merges cross-network window rows" },
  // seller-facts.ts: cross-network siblings (2026-12-25)
  { file: SELLER_FACTS, line: "cross_network_purchase_endpoint_ids: string[] | null;", kind: "carry", why: "SQL column for cross-network sibling ids" },
  {
    file: SELLER_FACTS,
    line: "AND x402_endpoints.network IS NOT NULL",
    kind: "shape",
    why: "cross-network reading needs the listing network",
  },
  {
    file: SELLER_FACTS,
    line: "AND s.network IS DISTINCT FROM x402_endpoints.network",
    kind: "shape",
    why: "sibling listing is on another network; equality on purchase rows, not on listing row",
  },
  {
    file: SELLER_FACTS,
    line: 'AND ${crossListingDeliveredVisiblePurchaseSql("pu", sql`x402_endpoints.network`, sql`x402_endpoints.pay_to`)}',
    kind: "shape",
    why: "purchase row matches this listing network and pay_to; equality only",
    count: 2,
  },
  {
    file: SELLER_FACTS,
    line: "const crossNetworkSiblingIds = Array.isArray(ep.cross_network_purchase_endpoint_ids)",
    kind: "shape",
    why: "reads cross-network siblings from SQL",
  },
  {
    file: SELLER_FACTS,
    line: "? ep.cross_network_purchase_endpoint_ids.filter((id) => id !== ep.id)",
    kind: "shape",
    why: "drops self from cross-network sibling list",
  },
  { file: SELLER_FACTS, line: "...crossNetworkSiblingIds,", kind: "carry", why: "includes cross-network siblings in purchase endpoint ids" },
  { file: SELLER_FACTS, line: "crossNetworkSiblingIds,", kind: "carry", why: "purchase scope and fetch options", count: 2 },
  // seller-facts.ts and decide.ts: the last delivery per network, for an answer about a named network (2026-12-30).
  // The verdict does not read it. verified_terms is still the newest row over every network.
  { file: SELLER_FACTS, line: 'import { networkTermsOf, type NetworkTerms } from "./network-terms";', kind: "carry", why: "import" },
  { file: SELLER_FACTS, line: "termsByNetwork?: NetworkTerms[];", kind: "shown", why: "result type" },
  { file: SELLER_FACTS, line: "SELECT DISTINCT ON (network)", kind: "shown", why: "the last delivery per network" },
  { file: SELLER_FACTS, line: "tx_hash, pay_to, asset, amount_units, network, attempted_at::text AS attempted_at, attempted_at AS attempted_ts,", kind: "shown", why: "terms of that delivery" },
  { file: SELLER_FACTS, line: "ORDER BY network, attempted_at DESC, id DESC", kind: "shown", why: "order that DISTINCT ON needs" },
  { file: SELLER_FACTS, line: "const termsByNetwork = networkTermsOf(rowsOf<Record<string, unknown>>(verifiedTermsRows), (r) => ({", kind: "shown", why: "reads those rows" },
  { file: SELLER_FACTS, line: "termsByNetwork,", kind: "shown", why: "returns them" },
  { file: DECIDE, line: 'import type { NetworkTerms, OtherNetworkDelivery } from "./network-terms";', kind: "carry", why: "import" },
  { file: DECIDE, line: "terms_by_network?: NetworkTerms[];", kind: "shown", why: "internal field. presentDecision removes it" },
  { file: DECIDE, line: "other_network_delivery?: OtherNetworkDelivery;", kind: "shown", why: "response type. The /decision route sets it, and decide() never does" },
  { file: DECIDE, line: "const { catalog_pay_to: _catalog, terms_by_network: _byNetwork, ...withoutCatalog } = result;", kind: "shown", why: "removes the internal field from the response" },
  { file: DECIDE, line: "void _byNetwork;", kind: "carry", why: "unused name" },
  { file: DECIDE, line: "termsByNetwork?: NetworkTerms[];", kind: "shown", why: "input type" },
  { file: DECIDE, line: "...(input.termsByNetwork?.length ? { terms_by_network: input.termsByNetwork } : {}),", kind: "shown", why: "copies the internal field, before recommendation" },
  { file: DECIDE, line: "termsByNetwork: loaded.termsByNetwork,", kind: "shown", why: "passes the internal field through" },
  // decide.ts
  { file: DECIDE, line: "verified_pay_to_by_network: VerifiedPayTo[];", kind: "shown", why: "response type" },
  { file: DECIDE, line: "verifiedPayToByNetwork?: VerifiedPayTo[];", kind: "shown", why: "input type" },
  {
    file: DECIDE,
    line: "verified_pay_to_by_network: input.verifiedPayToByNetwork ? input.verifiedPayToByNetwork.map((v) => ({ ...v })) : [],",
    kind: "shown",
    why: "copies the shown field into the payer response",
  },
  { file: DECIDE, line: "network_unmatched?: boolean;", kind: "shown", why: "response type. The /decision route sets it on an answer with no verdict, and decide() never does" },
  { file: DECIDE, line: "verified_pay_to_by_network: [],", kind: "shown", why: "payee response" },
  { file: DECIDE, line: "verifiedPayToByNetwork: loaded.verifiedPayToByNetwork ?? [],", kind: "shown", why: "passes the shown field through" },
  // 2027-01-02.1: a purchase of the declared example query is read for a listing only when network and payTo are equal.
  // Equality only. The same comparison on every network, with no branch on which network it is.
  { file: SELLER_FACTS, line: "purchaseNetworkPayToMatchesListing,", kind: "carry", why: "passes the field to the equality check" },
  { file: SELLER_FACTS, line: "network: string | null | undefined,", kind: "carry", why: "passes the field to the equality check" },
  { file: SELLER_FACTS, line: "return purchaseNetworkPayToMatchesListing(p.network, p.payTo ?? null, network ?? null, payTo ?? null);", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: SELLER_FACTS, line: "| \"listingNetwork\"", kind: "carry", count: 2, why: "passes the field to the equality check" },
  { file: SELLER_FACTS, line: "examplePaidThisListing(p, input.listingNetwork, input.listingPayTo) &&", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: SELLER_FACTS, line: "if (!examplePaidThisListing(sibling, input.listingNetwork, input.listingPayTo)) continue;", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: SELLER_FACTS, line: "const regularSiblingIds = [...resourceIdSiblingIds, ...crossNetworkSiblingIds];", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: SELLER_FACTS, line: "if (exampleRow && rawPurchaseMatchesListing(exampleRow, purchaseScope.listingNetwork, purchaseScope.listingPayTo)) {", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "import { canonicalNetworkId } from \"@/lib/observatory/chains\";", kind: "carry", why: "passes the field to the equality check" },
  { file: WINDOW_SQL, line: "p.tx_hash, network, p.pay_to,", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "export function purchaseNetworkMatchesListing(purchaseNetwork: string | null, listingNetwork: string | null): boolean {", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "if (listingNetwork == null || purchaseNetwork == null) return false;", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "return canonicalNetworkId(purchaseNetwork) === canonicalNetworkId(listingNetwork);", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "export function purchaseNetworkPayToMatchesListing(", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "purchaseNetwork: string | null,", kind: "carry", why: "passes the field to the equality check" },
  { file: WINDOW_SQL, line: "listingNetwork: string | null | undefined,", kind: "carry", count: 2, why: "passes the field to the equality check" },
  { file: WINDOW_SQL, line: "if (listingNetwork == null || listingPayTo == null) return false;", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "purchaseNetworkMatchesListing(purchaseNetwork, listingNetwork) &&", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "const network = row.network === null || row.network === undefined ? null : String(row.network);", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "return purchaseNetworkPayToMatchesListing(network, payTo, listingNetwork ?? null, listingPayTo ?? null);", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "const listingNetwork = scope.listingNetwork;", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "typeof listingNetwork === \"string\" &&", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "listingNetwork !== \"\" &&", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
  { file: WINDOW_SQL, line: "sql`(${endpointIdInSql(sql.raw(`${alias}.endpoint_id`), scope.exampleQuerySiblingIds)} AND ${sql.raw(deliveredPredicate(alias))} AND ${crossListingDeliveredVisiblePurchaseSql(alias, listingNetwork, listingPayTo)})`,", kind: "shape", why: "same network as the listing, equality only, the same on every network" },
];

/**
 * Whole files that are checked. Together they are the path from a purchase row to the recommendation:
 * the SQL that loads the rows, the row classifier, the facts and the formula. reader.ts (the /sellers board)
 * and the per-network record modules (request-query.ts, payer-balance-history.ts) are checked by behavior in
 * section 3 instead.
 */
const CHECKED_FILES = [RULES, FIX_MODES, DELIVERY, SELLER_FACTS, PURCHASE_INPUT, WINDOW_SQL, DECIDE];

const NETWORK_WORD = /network|chain|caip|facilitator|eip155|solana/i;
const RAIL_NAMES = new Set(
  "base celo tempo avalanche polygon arbitrum optimism xrpl stellar hedera sui aptos near arc coinbase cdp payai thirdweb stripe circle".split(" "),
);
/** Identifiers that contain a rail name as a plain English word. */
const NOT_A_NETWORK = new Set(["BASE_FIX_MODES", "baseKey"]);
/** Words in string and SQL text that name a network column or id. */
const SQL_NETWORK = /\bnetwork\b|eip155|solana:|chain_id|caip/gi;
const CHAIN_ID_NUMBERS = new Set(["8453", "84532", "42220", "44787", "42161", "43114", "4217", "42431", "5042"]);

const segmentsOf = (id: string) =>
  id
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

function namesNetwork(node: ts.Node, sf: ts.SourceFile): boolean {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
    const id = node.text;
    if (NOT_A_NETWORK.has(id) || id.endsWith("_LABEL")) return false;
    if (NETWORK_WORD.test(id)) return true;
    const segs = segmentsOf(id);
    // A lone `base` is an ordinary variable name. A rail name inside a longer identifier counts.
    return segs.some((s) => RAIL_NAMES.has(s) && !(s === "base" && segs.length === 1));
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    const v = node.text;
    return (
      NETWORK_WORD.test(v) && /^[A-Za-z0-9:_-]+$/.test(v)
        ? true
        : /^[a-z0-9]+:[A-Za-z0-9]+$/.test(v) && /^(eip155|solana|stellar|xrpl|hedera|sui|aptos|near|tempo|bip122|cosmos)$/i.test(v.split(":")[0]!)
          ? true
          : RAIL_NAMES.has(v.toLowerCase()) || /^0x(2105|14a34|a4ec|a4b1|a86a)$/i.test(v) || /^0x[0-9a-fA-F]{40}$/.test(v)
    );
  }
  if (ts.isNumericLiteral(node)) return CHAIN_ID_NUMBERS.has(node.text);
  void sf;
  return false;
}

/** Trimmed source lines that name a network, inside `nodes`. */
function networkLines(sf: ts.SourceFile, nodes: readonly ts.Node[]): string[] {
  const lines = sf.text.split("\n");
  const seen = new Set<number>();
  const visit = (n: ts.Node) => {
    if (namesNetwork(n, sf)) seen.add(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line);
    // Every string and template text, tagged or not, so SQL built in a plain template is read too. A network column
    // or id in SQL filters rows by network.
    if (
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isStringLiteral(n)
    ) {
      const text = n.getText(sf);
      const start = n.getStart(sf);
      for (const m of text.matchAll(SQL_NETWORK)) seen.add(sf.getLineAndCharacterOfPosition(start + m.index!).line);
    }
    ts.forEachChild(n, visit);
  };
  for (const n of nodes) visit(n);
  return [...seen].sort((a, b) => a - b).map((i) => lines[i]!.trim());
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

function functionsNamed(sf: ts.SourceFile, names: readonly string[]): ts.Node[] {
  const found = new Map<string, ts.Node>();
  sf.forEachChild((n) => {
    if (ts.isFunctionDeclaration(n) && n.name && names.includes(n.name.text)) found.set(n.name.text, n);
  });
  for (const name of names) assert.ok(found.has(name), `${sf.fileName}: function ${name} not found`);
  return [...found.values()];
}

/** Lines with a comparison, a condition or a lookup. A "carry" line may not have one. */
const BRANCH_SYNTAX = /===|!==|==|!=|\bif\b|(?<!\?)\?(?![?.])|\bswitch\b|\bcase\b|&&|\|\||\.includes\(|\.has\(|\.test\(/;

function check(file: string, got: string[]) {
  const entries = NETWORK_LINES.filter((e) => e.file === file);
  const want = new Map<string, number>();
  for (const e of entries) want.set(e.line, (want.get(e.line) ?? 0) + (e.count ?? 1));
  const have = new Map<string, number>();
  for (const l of got) have.set(l, (have.get(l) ?? 0) + 1);
  const unlisted = [...have].filter(([l, n]) => (want.get(l) ?? 0) < n).map(([l]) => l);
  const stale = [...want].filter(([l, n]) => (have.get(l) ?? 0) !== n).map(([l]) => l);
  assert.deepEqual(unlisted, [], `${file}: lines that name a network and are not in NETWORK_LINES`);
  assert.deepEqual(stale, [], `${file}: NETWORK_LINES entries that no longer match the code`);
}

test("NETWORK_LINES has exactly one seller-side exception, and carry lines have no branch", () => {
  const sellerSide = NETWORK_LINES.filter((e) => e.kind === "seller-side");
  assert.equal(sellerSide.length, 1, "only BASE_ONLY_SELLER_SIDE_400_422 may make the seller's side depend on the network");
  assert.equal(sellerSide[0]!.count ?? 1, 1);
  const sf = parse(FIX_MODES);
  const fn = functionsNamed(sf, ["isSettledSellerFixableInput"])[0]!;
  assert.ok(fn.getText(sf).includes(sellerSide[0]!.line), "the exception sits in isSettledSellerFixableInput");
  for (const e of NETWORK_LINES) {
    assert.ok(e.why.length > 0, e.line);
    if (e.kind === "carry") assert.doesNotMatch(e.line.replace(/^[?:] /, "").replace(/"[^"]*"/g, '""'), BRANCH_SYNTAX, `carry line with a branch: ${e.line}`);
  }
});

test("rules.ts holds the formula and names no network", () => {
  const sf = parse(RULES);
  assert.ok(sf.text.includes("export function decidePayer"), "the formula lives in rules.ts");
  assert.deepEqual(networkLines(sf, [sf]), []);
  // The "shown" data never reaches the formula.
  assert.doesNotMatch(sf.text, /verifiedTerms|verified_terms|verifiedPayTo|verified_pay_to/);
});

for (const file of CHECKED_FILES) {
  test(`${file} names a network only on the lines in NETWORK_LINES`, () => {
    const sf = parse(file);
    check(file, networkLines(sf, [sf]));
  });
}

test("every NETWORK_LINES entry is in a checked file", () => {
  for (const e of NETWORK_LINES) assert.ok(CHECKED_FILES.includes(e.file), e.file);
});

// ---------------------------------------------------------------------------------------------
// 3. vet402's own per-network history is pinned
// ---------------------------------------------------------------------------------------------

test("vet402's per-network history tables are unchanged", () => {
  assert.deepEqual(PAYER_UNFUNDED_WINDOWS, [
    { networks: ["eip155:8453", "base"], from: "2026-09-13T00:00:00Z", until: "2026-09-15T23:49:00Z" },
  ]);
  assert.deepEqual([...BASE_NETWORKS], ["eip155:8453", "base"]);
  assert.equal(BASE_DECLARED_QUERY_SINCE, "2026-09-27T23:27:16Z");
  assert.deepEqual([...TEMPO_QUERY_NETWORKS], ["eip155:4217", "eip155:42431"]);
  assert.deepEqual(
    OTHER_CHAIN_QUERY_UNSENT_UNTIL.map((g) => ({ until: g.until, networks: [...g.networks] })),
    [
      { until: "2026-09-21T06:00:30Z", networks: ["xrpl:0"] },
      { until: "2026-10-01T12:00:20Z", networks: ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"] },
      { until: "2026-10-19T04:05:17Z", networks: ["eip155:5042", "eip155:42220", "stellar:pubnet", "eip155:56"] },
      { until: "2026-11-02T04:55:29Z", networks: ["eip155:42161", "eip155:43114"] },
    ],
  );
  assert.deepEqual(
    PAYER_BALANCE_HISTORY.map((h) => [...h.networks]),
    PAYER_BALANCE_HISTORY.map(() => ["eip155:8453", "base"]),
    "wallet history is rebuilt for Base only",
  );
});

const HISTORY_NETWORKS = [...NETWORKS, "eip155:42431"];
const HISTORY_DATES = (() => {
  const out = new Set<string>();
  for (let t = Date.parse("2026-08-01T00:00:00Z"); t <= Date.parse("2026-11-30T00:00:00Z"); t += 3 * 86_400_000) out.add(new Date(t).toISOString());
  const edges = [BASE_DECLARED_QUERY_SINCE, DECLARED_QUERY_RECORD_SINCE, PAYER_FUNDS_GATE_SINCE, ...OTHER_CHAIN_QUERY_UNSENT_UNTIL.map((g) => g.until)];
  for (const e of edges) for (const d of [-1000, 0, 1000]) out.add(new Date(Date.parse(e) + d).toISOString());
  return [...out];
})();

test("query_not_sent (vet402's side) follows the per-network cutoffs and nothing else", () => {
  const base = row({
    method: "GET",
    meta: {},
    schema: { properties: { input: { properties: { queryParams: { required: ["q"], properties: { q: { type: "string" } } } } } } },
    declaredInput: { query: "declared", body: "none" },
  });
  const wrong: string[] = [];
  for (const network of HISTORY_NETWORKS)
    for (const at of HISTORY_DATES) {
      const t = Date.parse(at);
      const until = OTHER_CHAIN_QUERY_UNSENT_UNTIL.find((g) => (g.networks as readonly string[]).includes(network))?.until;
      const want = isBase(network)
        ? t < Date.parse(BASE_DECLARED_QUERY_SINCE)
        : !(TEMPO_QUERY_NETWORKS as readonly string[]).includes(network) &&
          until !== undefined &&
          t >= Date.parse(DECLARED_QUERY_RECORD_SINCE) &&
          t < Date.parse(until);
      if (isQueryNotSent({ ...base, network, attemptedAt: at }) !== want) wrong.push(`${network} ${at}`);
    }
  assert.deepEqual(wrong, []);
});

test("vet402's wallet check (c) depends on the network only through the Base wallet history", () => {
  const payer = PAYER_BALANCE_HISTORY[0]!.payer;
  const wrong: string[] = [];
  for (const at of HISTORY_DATES) {
    const baseResult = payerFundsAtSigning({ network: "eip155:8453", payer, attemptedAt: at, amountUnits: "10000" });
    for (const network of HISTORY_NETWORKS) {
      const got = payerFundsAtSigning({ network, payer, attemptedAt: at, amountUnits: "10000" });
      const want = Date.parse(at) >= Date.parse(PAYER_FUNDS_GATE_SINCE) ? "funded" : isBase(network) ? baseResult : "unknown";
      if (got !== want) wrong.push(`${network} ${at} ${got}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// ---------------------------------------------------------------------------------------------
// 4. decide.ts passes the recommendation through
// ---------------------------------------------------------------------------------------------

test("decide.ts returns the recommendation of decidePayer, and only the sanctions block can replace it", () => {
  const sf = parse("src/lib/decision/decide.ts");
  const problems: string[] = [];
  const dDecls: string[] = [];
  let fromPayer = 0;
  let fromBlock = 0;
  const isAssign = (k: ts.SyntaxKind) => k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
  const mentions = (n: ts.Node, name: string): boolean =>
    (ts.isIdentifier(n) && n.text === name) || n.getChildren(sf).some((c) => mentions(c, name));
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === "d") {
      dDecls.push(n.parent.getText(sf).split("=")[0]!.trim() + " = " + (n.initializer?.getText(sf).split("(")[0] ?? ""));
    }
    if (ts.isPropertyAssignment(n) && n.name.getText(sf) === "recommendation") {
      const v = n.initializer.getText(sf);
      if (v === "d.recommendation") fromPayer++;
      else if (v === "blocked.recommendation") fromBlock++;
      else if (v !== "s.recommendation") problems.push(`recommendation: ${v}`);
    }
    if (ts.isShorthandPropertyAssignment(n) && n.name.text === "recommendation") problems.push("shorthand recommendation");
    if (ts.isBinaryExpression(n) && isAssign(n.operatorToken.kind)) {
      if (mentions(n.left, "recommendation") || mentions(n.left, "d")) problems.push(`assignment: ${n.getText(sf)}`);
    }
    if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && mentions(n.operand, "d")) problems.push(n.getText(sf));
    if (ts.isDeleteExpression(n) && mentions(n.expression, "d")) problems.push(n.getText(sf));
    if (ts.isCallExpression(n) && /^(Object\.(assign|defineProperty|defineProperties)|Reflect\.(set|defineProperty))$/.test(n.expression.getText(sf))) {
      if (n.arguments[0] && mentions(n.arguments[0], "d")) problems.push(n.getText(sf));
    }
    if (ts.isObjectLiteralExpression(n)) {
      const props = n.properties;
      const at = props.findIndex((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === "recommendation");
      if (at >= 0 && props.slice(at + 1).some((p) => ts.isSpreadAssignment(p))) problems.push("a spread after recommendation can replace it");
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.deepEqual(problems, []);
  // The formula gets the facts and the options as they came in, for every network.
  assert.equal(sf.text.match(/decidePayer\(/g)?.length, 1);
  assert.ok(sf.text.includes("const d = decidePayer(input.facts, options);"));
  assert.ok(sf.text.includes("const options: PayerOptions = { ...input.options, now: input.options.now ?? now };"));
  assert.ok(fromPayer >= 1, "the payer decision carries d.recommendation");
  // Rules 2026-12-31.1: one answer reads `blocked`, and `blocked` is the payer decision passed through the sanctions block.
  assert.equal(fromBlock, 1);
  assert.equal(sf.text.match(/\bblocked\b(?=\s*=)/g)?.length, 1, "blocked is set once");
  assert.match(
    sf.text,
    /const pay_to_flags = payToFlagsForPayer\(input\);\s*const blocked = withPayToSanctionsBlock\(\{\s*recommendation: d\.recommendation,\s*reason_codes: d\.reason_codes,\s*pay_to_flags,\s*\}\);/,
  );
  for (const recommendation of ["ALLOW", "WARN", "BLOCK"] as const) {
    const plain = { recommendation, reason_codes: ["l0_pass"], pay_to_flags: [] };
    assert.equal(withPayToSanctionsBlock(plain), plain, "no flag, no change");
    const flagged = withPayToSanctionsBlock({ ...plain, pay_to_flags: [{}] });
    assert.deepEqual([flagged.recommendation, flagged.reason_codes], ["BLOCK", ["l0_pass", "pay_to_on_public_sanctions_list"]]);
  }
  assert.deepEqual(dDecls.sort(), ["const d = decidePayee", "const d = decidePayer"].sort(), "d is const and comes from the rules");
});
