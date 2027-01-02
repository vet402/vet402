// 為替の仕事で、URL の query が頼まれた通貨の組を名指す掲載を先にする。
import { test } from "node:test";
import assert from "node:assert/strict";
import { findRuleSummary } from "@/lib/find/find-handler";
import { pairAsked } from "@/lib/find/fx-pair";
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { jobOf, type ParsedJob } from "@/lib/find/terms";

const row = (url: string, description: string | null, delivered = 1): FindListing => ({
  observatoryId: url, resourceKey: url.slice(8).split("?")[0]!, url, description, priceAsset: "USDC", priceAmount: "1000", network: "eip155:8453", method: "GET",
  delivered30d: delivered, paidAttempts30d: delivered, resultUnseen30d: 0, lastAttemptAt: "2026-12-15T00:00:00.000Z",
});
const NGN = "https://ngn.example/api/quote?from=USDT&to=NGN&amount=100";
const USD_NGN = "https://usd.example/api/quote?base=NGN&quote=USD";
const EUR = "https://eur.example/api/quote?from=USD&to=EUR";
// 道が仕事の語だけでできていて、届いた数も多い、どの通貨にも使える為替の店。
const GENERIC = Array.from({ length: 12 }, (_, i) => row(`https://fx${i}.example/exchange-rate`, "Exchange rate for USD and other currencies", 40));
const rank = (q: string, pool: FindListing[], more: Partial<ParsedJob> = {}) => rankFindAlternatives(pool, null, 3, { ...jobOf(q), ...more }).alternatives.map((s) => s.url);

test("頼まれた組の掲載が、道の語も届いた数も勝る店より先に来る", () => {
  for (const q of ["USDT to NGN rate", "USDT NGN exchange rate", "NGN to USD rate", "USD NGN exchange rate", "NGN exchange rate"]) assert.equal(rank(q, [...GENERIC, row(NGN, null)])[0], NGN, q);
});

test("そのままの組が、ドルを読み替えた組より先。頼まれていない組は先にしない", () => {
  const pool = [...GENERIC, row(NGN, null, 30), row(USD_NGN, null), row(EUR, null)];
  assert.deepEqual(rank("USD to NGN rate", pool).slice(0, 2), [USD_NGN, NGN]);
  assert.deepEqual(rank("USDT to NGN rate", pool).slice(0, 2), [NGN, USD_NGN]);
  for (const q of ["USD to KES rate", "USD exchange rate", "currency exchange rate", "EUR GBP JPY exchange rate"]) assert.deepEqual(rank(q, pool).map((url) => url.includes("/exchange-rate")), [true, true, true], q);
});

test("組の読み: 両側に別々に当たる時だけ", () => {
  assert.equal(pairAsked(NGN, ["usdt", "ngn"]), 2);
  assert.equal(pairAsked(NGN, ["ngn"]), 2);
  assert.equal(pairAsked(NGN, ["ngn", "usd"]), 1);
  assert.equal(pairAsked(NGN, ["usd", "usdc"]), 0, "片側に 2 つは当てない");
  assert.equal(pairAsked(NGN, ["usd"]), 0);
  assert.equal(pairAsked(EUR, ["usd"]), 0, "ドルだけの文を、ユーロとの組に決めつけない");
  assert.equal(pairAsked(EUR, ["eurc", "usd"]), 0, "EURC はドルでもユーロの代わりでもない");
  assert.equal(pairAsked(NGN, ["eurc", "ngn"]), 0, "EURC をドルに読み替えない");
  assert.equal(pairAsked(NGN, ["kes"]), 0);
  assert.equal(pairAsked(NGN, ["usd", "ngn", "kes"]), 0, "3 つの通貨は、1 つの組では答えられない");
  assert.equal(pairAsked("https://fx.example/exchange-rate", ["usd", "ngn"]), 0);
  assert.equal(pairAsked(NGN, undefined), 0);
  for (const coin of ["USDC", "USDG", "USAT", "PYUSD", "FDUSD", "DAI"]) {
    assert.equal(pairAsked(`https://x.example/q?from=${coin}&to=NGN`, ["usd", "ngn"]), 1, coin);
    assert.equal(pairAsked(`https://x.example/q?from=NGN&to=${coin}`, ["usd", "ngn"]), 1, coin);
  }
});

test("有料の find の順は変えない", () => {
  const pool = [...GENERIC, row(NGN, "Exchange rate quote for NGN"), row("https://paid.example/v1/fx/quote?from=USDT&to=NGN", "Exchange rate quote for NGN")];
  const now = rank("USDT to NGN rate", pool, { pathOnly: true });
  assert.deepEqual(now.map((url) => url.includes("to=NGN")), [false, false, false]);
  assert.deepEqual(now, rank("USDT to NGN rate", pool, { pathOnly: true, currencies: undefined }));
});

test("為替でない文には通貨の欄を付けない。短い説明は上限の中", () => {
  assert.equal(jobOf("BTC price in USD").currencies, undefined);
  assert.deepEqual(jobOf("USDT to NGN rate").currencies, ["usdt", "ngn"]);
  assert.ok(findRuleSummary(10, 90).length < 320, String(findRuleSummary(10, 90).length));
});
