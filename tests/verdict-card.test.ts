// U6 (2026-11-29, owner D5 approved): one verdict card on the home check result and at the top of /sellers/<host>.
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verdictCardDataFromCheck, lastDeliveredLabel } from "@/lib/verdict/card-data";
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
  assert.equal(lastDeliveredLabel(d), "No delivered paid test yet");
  assert.equal(lastDeliveredLabel({ lastDeliveredAt: null, paidAttempts: 0 }), "No paid test yet");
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
  assert.match(read(VIEW), /href="#badge"/);
});

test("layer marks say their result to screen readers", () => {
  assert.match(read("src/components/site/verdict/MonochromeLayerMark.tsx"), /className="sr-only"[\s\S]{0,40}\{label\} \{verdict\}/);
});
