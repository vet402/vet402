// U6 (2026-11-29, owner D5 approved): one verdict card on the home check result and at the top of /sellers/<host>.
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verdictCardDataFromCheck, lastDeliveredLabel, evidenceLine, termsFromCheck } from "@/lib/verdict/card-data";
import type { CheckJson } from "@/lib/verdict/fetch-check";

const read = (p: string) => readFileSync(p, "utf8");
const VIEW = "src/components/site/verdict/VerdictCardView.tsx";

test("home result and seller page render the same card component", () => {
  assert.match(read("src/components/site/home/PasteCheck.tsx"), /<VerdictCardView\b/);
  assert.match(read("src/components/site/verdict/SellerVerdictCard.tsx"), /<VerdictCardView\b/);
  assert.match(read("src/app/sellers/[host]/page.tsx"), /<SellerVerdictCard\b/);
});

test("no preview-only routes remain", () => {
  for (const p of ["src/app/preview/check/page.tsx", "src/app/sellers/[host]/card/page.tsx"]) {
    assert.throws(() => read(p), `${p} should not exist`);
  }
});

test("card order: verdict, delivered, last delivery, transaction, then copy field, then reasons", () => {
  const v = read(VIEW);
  const at = (s: string) => {
    const i = v.indexOf(s);
    assert.ok(i > 0, `missing ${s}`);
    return i;
  };
  const order = [">Verdict<", ">Delivered<", ">Last delivered paid test<", ">Transaction<", "<VerdictCardCopyPanel", "data.reasonCodes.map"];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]!) < at(order[i]!), `${order[i - 1]} before ${order[i]}`);
});

test("verdicts differ by shape and word, and the card carries the measurement line", () => {
  const v = read(VIEW);
  assert.match(v, /VerdictShapeMark/);
  assert.match(v, /This is a measurement\. It is not a guarantee\./);
});

test("card copy avoids guarantee words, we, em-dash and semicolons in visible strings", () => {
  for (const f of [VIEW, "src/components/site/verdict/SellerVerdictCard.tsx", "src/components/site/verdict/VerdictCardCopyPanel.tsx"]) {
    // Text between JSX tags on one line or across lines, without code (no "(" "=" or "return").
    const jsxText = [...read(f).matchAll(/>([^<>{}]+)</g)]
      .map((m) => m[1]!)
      .filter((t) => !/[=()]|\breturn\b/.test(t))
      .join(" ");
    assert.doesNotMatch(jsxText, /\b(certified|guaranteed|safe|we|our)\b/i, f);
    assert.doesNotMatch(jsxText, /[—–;]/, f);
  }
});

test("home: Try an example runs the check at once", () => {
  const src = read("src/components/site/home/PasteCheck.tsx");
  assert.match(src, /data-testid="paste-try-example"/);
  assert.match(src, /const runExample = useCallback\(\(\) => \{[\s\S]*?void runCheck\(EXAMPLE_X402_URL\)/);
});

const base = {
  recommendation: "ALLOW",
  reason_codes: ["l0_pass", "l1_delivered"],
  reasons: [],
  canonical_url: "https://api.example.com/v1/x",
  as_of: "2026-11-29T00:00:00Z",
  evidence_age: { last_delivered_at: "2026-11-28T10:00:05.400Z" },
  delivery: { paid_attempts: 3, delivered: 3, window_days: 30, last_attempt_at: "2026-11-28T10:00:05Z" },
  l0_status: "pass",
  l1_purchases: [
    { attempted_at: "2026-11-27T10:00:00Z", status: "failed", tx_hash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa11", explorer_url: "https://basescan.org/tx/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa11" },
    { attempted_at: "2026-11-28T10:00:05Z", status: "delivered", tx_hash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb22", explorer_url: "https://basescan.org/tx/0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb22" },
  ],
} as unknown as CheckJson;

test("transaction is the purchase at the last delivered second", () => {
  const d = verdictCardDataFromCheck(base, "https://api.example.com/v1/x", "https://vet402.com/api/v1/check?url=x");
  assert.equal(d.txHref, "https://basescan.org/tx/0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb22");
  assert.equal(lastDeliveredLabel(d), "2026-11-28 10:00 UTC");
});

test("no delivery: no time from a failed attempt, no transaction, the empty-state words", () => {
  const none = { ...base, evidence_age: { last_delivered_at: null }, delivery: { ...base.delivery, delivered: 0 } } as unknown as CheckJson;
  const d = verdictCardDataFromCheck(none, "https://api.example.com/v1/x", "u");
  assert.equal(d.txHref, null);
  assert.equal(d.hasDeliveredTx, false);
  assert.equal(lastDeliveredLabel(d), "No delivered paid test shown now");
  assert.equal(lastDeliveredLabel({ lastDeliveredAt: null, paidAttempts: 0 }), "No paid test shown now");
});

test("explorer links outside the public explorers are not linked", () => {
  const evil = {
    ...base,
    l1_purchases: [{ ...base.l1_purchases[1]!, explorer_url: "javascript:alert(1)" }],
  } as unknown as CheckJson;
  const d = verdictCardDataFromCheck(evil, "https://api.example.com/v1/x", "u");
  assert.equal(d.txHref, null);
  assert.equal(d.hasDeliveredTx, true);
});

test("delivered but the purchase is outside the five recent rows: point at the record, not None", () => {
  const v = read(VIEW);
  assert.match(v, /data\.lastDeliveredAt && recordHref \? \([\s\S]{0,200}In the full record/);
  assert.match(v, /data\.lastDeliveredAt \? \([\s\S]{0,120}In the purchase record below/);
  const old = { ...base, l1_purchases: [base.l1_purchases[0]!] } as unknown as CheckJson;
  const d = verdictCardDataFromCheck(old, "https://api.example.com/v1/x", "u");
  assert.equal(d.hasDeliveredTx, false);
  assert.ok(d.lastDeliveredAt, "the delivery time is still shown");
});

test("seller page keeps the server-rendered badge section, and the card links to it", () => {
  assert.match(read("src/app/sellers/[host]/page.tsx"), /<SellerHostBadgeSection host=\{detail\.host\} \/>/);
  assert.match(read("src/components/site/sellers/SellerHostBadgeSection.tsx"), /id="badge"/);
  assert.match(read(VIEW), /\/sellers\/\$\{encodeURIComponent\(host\)\}#badge/);
});

test("layer marks say their result to screen readers", () => {
  assert.match(read("src/components/site/verdict/MonochromeLayerMark.tsx"), /className="sr-only"[\s\S]{0,40}\{label\} \{verdict\}/);
});

// Trial feedback 2026-12-07 items 2, 3, 4: the sample behind the verdict, the terms the ALLOW line names, and the chain of the transaction.
const arbitrumAllow = {
  recommendation: "ALLOW",
  reason_codes: ["l0_pass", "l1_delivered", "l2_conform"],
  reasons: [],
  canonical_url: "https://api.specstream.ai/v1/web-search",
  as_of: "2026-12-06T20:15:28.892Z",
  evidence_age: { last_delivered_at: "2026-11-17T18:01:37.510Z", days_since_last_delivery: 19.1, tier: "aging" },
  delivery: { paid_attempts: 1, delivered: 1, window_days: 30, last_attempt_at: "2026-11-17T18:01:37.510Z" },
  l0_status: "pass",
  verified_terms: {
    purchase_id: "eip155:42161:0x4107",
    pay_to: "0x3bae2d472340982c40004933bc042b600a37541d",
    asset: "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
    amount: "7000",
    decimals: 6,
    network: "eip155:42161",
    scheme: "exact",
    protocol: "x402",
    verified_at: "2026-11-17T18:01:37.510Z",
  },
  l1_purchases: [
    {
      attempted_at: "2026-11-17T18:01:37Z",
      network: "eip155:42161",
      status: "settled",
      tx_hash: "0x4107df3dcb0169a94c26d29d13db0dc28e4d6baf0b8b565faa2a05ca52a12426",
      explorer_url: "https://arbiscan.io/tx/0x4107df3dcb0169a94c26d29d13db0dc28e4d6baf0b8b565faa2a05ca52a12426",
    },
  ],
} as unknown as CheckJson;

test("ALLOW card says the sample size, the age, and the API tier next to the verdict", () => {
  const d = verdictCardDataFromCheck(arbitrumAllow, "https://api.specstream.ai/v1/web-search", "x");
  assert.equal(evidenceLine(d), "1 paid test in the last 30 days, last delivery 19 days ago (aging)");
  assert.match(read(VIEW), /data-testid="verdict-evidence"[\s\S]{0,40}evidenceLine\(data\)/);
});

test("card shows recipient, network and amount from verified_terms, in ledger units", () => {
  const d = verdictCardDataFromCheck(arbitrumAllow, "https://api.specstream.ai/v1/web-search", "x");
  assert.deepEqual(d.terms, {
    payTo: "0x3bae2d472340982c40004933bc042b600a37541d",
    payToShort: "0x3bae…541d",
    network: "Arbitrum One",
    amount: "0.007 USDC",
  });
  assert.equal(termsFromCheck({ verified_terms: null }), null);
  assert.equal(termsFromCheck({ verified_terms: { ...arbitrumAllow.verified_terms!, amount: "1500000" } })?.amount, "1.5 USDC");
});

test("the transaction carries its chain name", () => {
  const d = verdictCardDataFromCheck(arbitrumAllow, "https://api.specstream.ai/v1/web-search", "x");
  assert.equal(d.txChain, "Arbitrum One");
  assert.match(read(VIEW), /data-testid="verdict-tx-chain"/);
});

test("WARN with paid tests and no delivery says so, never a bare 0", () => {
  const d = verdictCardDataFromCheck(
    {
      ...base,
      recommendation: "WARN",
      evidence_age: { last_delivered_at: null, days_since_last_delivery: null, tier: "none" },
      delivery: { paid_attempts: 2, delivered: 0, window_days: 30 },
      l1_purchases: [],
    } as unknown as CheckJson,
    "https://api.example.com/v1/x",
    "x",
  );
  assert.equal(evidenceLine(d), "2 paid tests in the last 30 days, none delivered");
  assert.equal(d.terms, null);
});

test("audit N-2: zero tests in the window with an older delivery says both, not a bare count", () => {
  const base = { paidAttempts: 0, evidenceTier: "stale", windowDays: 30 } as const;
  assert.equal(evidenceLine({ ...base, daysSinceLastDelivery: 37.4 }), "No paid tests in the last 30 days. Last delivery 37 days ago");
  assert.equal(evidenceLine({ ...base, daysSinceLastDelivery: null }), "0 paid tests in the last 30 days");
});
