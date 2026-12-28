// 額の桁（2026-12-28）: check/batch・check/presign の照合と、掲載の price_usd。
import assert from "node:assert/strict";
import { test } from "node:test";
import { batchItemTermsMatch } from "@/lib/api/check-batch-terms";
import { compareAccepts } from "@/lib/api/presign-handler";
import { listingPriceUsd } from "@/lib/find/price-usd";
import type { TermsDecision } from "../packages/sdk/src/terms-match";

const EVM = "0x1111111111111111111111111111111111111111";
const EVM_OTHER = "0x2222222222222222222222222222222222222222";
const G = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const G_OTHER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const STELLAR_USDC = `USDC:${G_OTHER}`;
const JPYC = "0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29";
const RLUSD = "524C555344000000000000000000000000000000";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const UNKNOWN = "0x16e43840d8D79896A389a3De85aB0B0210C05685";

/** scale: 台帳の 1 単位（10^-6）が、402 の額でいくつか。null は比べられない網。 */
type Rail = { name: string; network: string; asset: string; payTo: string; other: string; scale: bigint | null };
const RAILS: Rail[] = [
  { name: "Base", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: EVM, other: EVM_OTHER, scale: 1n },
  { name: "Tempo", network: "eip155:4217", asset: "0x20C000000000000000000000b9537d11c60E8b50", payTo: EVM, other: EVM_OTHER, scale: 1n },
  { name: "Solana", network: SOL, asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", payTo: G, other: G_OTHER, scale: 1n },
  { name: "BNB", network: "eip155:56", asset: "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d", payTo: EVM, other: EVM_OTHER, scale: 10n ** 12n },
  { name: "JPYC", network: "eip155:137", asset: JPYC, payTo: EVM, other: EVM_OTHER, scale: 10n ** 12n },
  { name: "Stellar", network: "stellar:pubnet", asset: SAC, payTo: G, other: G_OTHER, scale: 10n },
  { name: "XRPL", network: "xrpl:0", asset: RLUSD, payTo: "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe", other: "rLNaPoKeeBjZe2qs6x52yVPZpZ8td4dc6w", scale: null },
  { name: "Hedera", network: "hedera:mainnet", asset: "0.0.456858", payTo: "0.0.12345", other: "0.0.999", scale: null },
  { name: "Robinhood", network: "eip155:4663", asset: USDG, payTo: EVM, other: EVM_OTHER, scale: 1n },
  { name: "unknown asset", network: "eip155:24101", asset: UNKNOWN, payTo: EVM, other: EVM_OTHER, scale: null },
];
const decision = (r: Rail, amount: string, over: Record<string, unknown> = {}): TermsDecision => ({
  verified_terms: { scheme: "exact", network: r.network, asset: r.asset, amount, decimals: 6, pay_to: r.payTo, ...over },
  verified_pay_to_by_network: [{ network: r.network, pay_to: r.payTo }],
  facts: { payees: [] },
});
/** batch と presign の答え。2 つは同じ照合なので、いつも同じ理由を言う。 */
function ask(r: Rail, d: TermsDecision, amount: string, over: Record<string, unknown> = {}) {
  const accept = { scheme: "exact", network: r.network, asset: r.asset, amount, payTo: r.payTo, ...over };
  const batch = batchItemTermsMatch(d, accept);
  const row = compareAccepts([accept], d)[0]!;
  assert.equal(row.amount, amount, "presign の行は、送られた額のまま（SDK は額で行を探す）");
  assert.equal(row.terms_match, batch.terms_match === "match");
  assert.deepEqual(row.reason_codes, batch.terms_reason_codes);
  return row.terms_match ? "match" : row.reason_codes.join();
}

for (const r of RAILS) {
  test(`${r.name}: 同額・高い・安い・受取先違い`, () => {
    const d = decision(r, "10000");
    const unit = r.scale ?? 1n;
    const at = (n: bigint) => ask(r, d, n.toString());
    assert.equal(at(10_000n * unit), r.scale ? "match" : "price_unverified");
    assert.equal(at(10_000n * unit + 1n), r.scale ? "price_above_declared" : "price_unverified");
    assert.equal(at(10_000n * unit - 1n), r.scale ? "match" : "price_unverified");
    assert.equal(at(1n), r.scale ? "match" : "price_unverified");
    assert.equal(at(0n), "price_unverified");
    assert.match(ask(r, d, (10_000n * unit).toString(), { payTo: r.other }), /^payee_mismatch$/);
    assert.equal(ask(r, d, "0", { payTo: r.other }), "payee_mismatch", "比べられない額でも、受取先の違いは言う");
  });
}

test("Stellar: 同じ USDC の別の綴りは同じ資産。方式の違いは言う", () => {
  const r = RAILS.find((x) => x.name === "Stellar")!;
  assert.equal(ask(r, decision(r, "10000"), "100000", { asset: STELLAR_USDC }), "match");
  assert.equal(ask(r, decision(r, "10000"), "100000", { scheme: "upto" }), "chain_or_asset_mismatch");
  assert.equal(ask(r, decision(r, "10000", { decimals: 7 }), "100000"), "price_unverified");
});

test("XRPL の資産のどの綴りも比べない。試験網の記録は本番網の額と比べない", () => {
  const xrpl = RAILS.find((x) => x.name === "XRPL")!;
  for (const asset of ["XRP", "RLUSD", "RLUSD:rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De"]) {
    for (const amount of ["1", "10000"]) assert.equal(ask({ ...xrpl, asset }, decision({ ...xrpl, asset }, "10000"), amount), "price_unverified", asset);
  }
  const stellar = RAILS.find((x) => x.name === "Stellar")!;
  assert.equal(ask(stellar, decision(stellar, "10000", { network: "stellar:testnet" }), "100000"), "price_unverified");
});

test("壊れた額・記録の無い額・別の網は match と言わない", () => {
  const base = RAILS[0]!;
  for (const amount of ["", "-1", "1e4", "0.01", " 1", "0x10"]) assert.equal(ask(base, decision(base, "10000"), amount), "evidence_unavailable", amount);
  assert.equal(ask(base, decision(base, "10000"), "9".repeat(79)), "price_above_declared");
  assert.equal(ask(base, { ...decision(base, "10000"), verified_terms: null, facts: { payees: [base.payTo] } }, "1"), "price_unverified");
  for (const paid of RAILS) for (const offered of RAILS) {
    if (paid.network === offered.network) continue;
    const d = { ...decision(paid, "10000"), verified_pay_to_by_network: [{ network: offered.network, pay_to: offered.payTo }] };
    const got = ask(offered, d, (10_001n * (offered.scale ?? 1n)).toString());
    assert.notEqual(got, "match", `${paid.name} → ${offered.name}`);
  }
});

test("性質: 402 の額が記録より高いのに match は 0 件。同じか安い額は、比べられる網なら必ず match", () => {
  let seed = 20261228;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const big = () => BigInt(Math.floor(rnd() * 10 ** (1 + Math.floor(rnd() * 12)))) + 1n;
  let higher = 0, wrong = 0;
  for (let i = 0; i < 20_000; i++) {
    const r = RAILS[Math.floor(rnd() * RAILS.length)]!;
    const last = big();
    const unit = r.scale ?? 1n;
    const pick = rnd();
    // 境目（±1）と、桁を取り違えた時に出る額を多めに混ぜる。
    const amount = pick < 0.3 ? last * unit + 1n : pick < 0.5 ? last * unit : pick < 0.7 ? last : pick < 0.8 ? 1n : big() * (rnd() < 0.5 ? unit : 1n);
    const got = ask(r, decision(r, last.toString()), amount.toString());
    // XRPL の 402 の整数 n は n RLUSD = 台帳の n × 10^6。ほかの比べられない網は、match が 1 件も無いことを見る。
    const above = r.name === "XRPL" ? amount * 10n ** 6n > last : amount > last * unit;
    if (above) higher++;
    if (got === "match" && (above || r.scale === null)) wrong++;
    if (r.scale !== null && amount <= last * unit) assert.equal(got, "match", `${r.name} ${amount}`);
  }
  assert.ok(higher > 5_000, `高い額の数 ${higher}`);
  assert.equal(wrong, 0);
});

test("price_usd: ドル建てで桁が分かる資産だけ", () => {
  const usd = (name: string, amount: string) => { const r = RAILS.find((x) => x.name === name)!; return listingPriceUsd(amount, r.asset, r.network); };
  assert.equal(usd("Base", "10000"), 0.01);
  assert.equal(listingPriceUsd("10000", RAILS[0]!.asset, "base"), 0.01);
  assert.equal(usd("BNB", "10000000000000000"), 0.01);
  assert.equal(usd("Stellar", "10000"), 0.001);
  assert.equal(usd("Hedera", "14584"), 0.014584);
  assert.equal(usd("JPYC", "3000000000000000000"), null, "円建て");
  assert.equal(listingPriceUsd("20000000", "0.0.0", "hedera:mainnet"), null, "HBAR");
  for (const asset of [RLUSD, "RLUSD:rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De", "XRP"]) assert.equal(listingPriceUsd("1", asset, "xrpl:0"), null, asset);
  assert.equal(usd("unknown asset", "1000"), null);
  for (const [network, asset] of [
    ["eip155:4663", USDG], ["eip155:4217", "0x20c0000000000000000000006a37da5c996874be"], ["eip155:1776", "0xa00C59fF5a080D2b954d0c75e46E22a0c371235a"],
    ["eip155:143", "0x754704Bc059F8C67012fEd69BC8A327a5aafb603"], ["eip155:196", "0x779ded0c9e1022225f8e0630b35a9b54be713736"], ["eip155:42220", "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e"],
  ] as const) assert.equal(listingPriceUsd("10000", asset, network), 0.01, network);
  assert.equal(listingPriceUsd("10000", "0x036CbD53842c5426634e7929541eC2318f3dCF7e", "eip155:84532"), null, "試験網のお金");
  assert.equal(listingPriceUsd("1230", "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", "eip155:8453"), null, "ユーロ建て");
  assert.equal(listingPriceUsd("1230", "0xc891EB4cbdEFf6e073e859e987815Ed1505c2ACD", "eip155:43114"), null, "ユーロ建て（Avalanche）");
  assert.equal(listingPriceUsd("10000", USDG, "eip155:8453"), null, "番地は網と組で読む");
  assert.equal(listingPriceUsd("1000", null, "eip155:8453"), null);
});
