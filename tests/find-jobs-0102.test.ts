// find-jobs-0102: real-job coverage, 90-day fallback, ticker price, symbol order (unit; DB in .pg).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleFind } from "@/lib/find/find-handler";
import { shortFindText } from "@/lib/short-url/find-answer";
import { findMayUseFallbackWindow } from "@/lib/find/find-rank-pass";
import { FIND_FALLBACK_WINDOW_DAYS, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { namesSymbol } from "@/lib/find/price-symbols";
import { jobOf, termsOfJob } from "@/lib/find/terms";
import { rankFindAlternatives } from "@/lib/find/rank";
import { listingFit } from "@/lib/find/fit";
import { readPlanOfJob } from "@/lib/find/pool";

const HOST = "https://seller-host.example";

function row(
  path: string,
  description: string,
  delivered = 10,
  attempts = 10,
  id = path,
): FindListing {
  const url = `${HOST}${path}`;
  return {
    observatoryId: id,
    resourceKey: `seller-host.example${path}`,
    url,
    description,
    priceAsset: "USDC",
    priceAmount: "1000",
    network: "eip155:8453",
    method: "GET",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-15T00:00:00.000Z",
  };
}

function depsWith(
  listingsByLike: Record<string, FindListing[]>,
  opts?: { checks?: Map<string, { recommendation: string }> },
) {
  const reads: { windowDays?: number }[] = [];
  return {
    reads,
    deps: {
      findAlternatives: async (like: string, _limit: number, ctx?: { windowDays?: number }) => {
        reads.push({ windowDays: ctx?.windowDays });
        return { fetchedAt: "2026-12-20T00:00:00.000Z", listings: listingsByLike[like] ?? [] };
      },
      checkRows:
        opts?.checks &&
        (async (batch: { observatoryId: string }[]) => {
          const m = new Map<string, { recommendation: string; reason_codes: string[]; checked_at: string }>();
          for (const b of batch) {
            const c = opts.checks!.get(b.observatoryId);
            m.set(b.observatoryId, {
              recommendation: c?.recommendation ?? "ALLOW",
              reason_codes: ["l0_pass"],
              checked_at: "2026-12-20T00:00:00.000Z",
            });
          }
          return m;
        }),
    },
  };
}

test("topics read real-job phrasing", () => {
  assert.deepEqual(termsOfJob("5 years of Toyota financials"), ["company financials"]);
  assert.deepEqual(termsOfJob("smart money flows"), ["smart money"]);
  assert.deepEqual(termsOfJob("trending liquidity pools"), ["liquidity pool"]);
  assert.deepEqual(termsOfJob("FDUSD price"), ["token price"]);
  assert.deepEqual(termsOfJob("smart contract"), []);
  assert.deepEqual(termsOfJob("swimming pool"), []);
  // 今まで読めていた文は変えない。記号と price のほかに語がある文も読み直さない。
  assert.deepEqual(termsOfJob("BTC price"), ["bitcoin price"]);
  assert.deepEqual(termsOfJob("NFT price"), ["nft"]);
  assert.deepEqual(termsOfJob("current price of FDUSD"), ["token price"]);
  for (const q of ["USD price", "GPU price", "FDUSD hotel price", "FDUSD PYUSD price", "FDUSD PRICE", "fdusd price"]) assert.deepEqual(termsOfJob(q), [], q);
  assert.deepEqual(termsOfJob("IT price"), []);
  assert.deepEqual(termsOfJob("API price"), []);
});

test("legacy jobs unchanged in query_terms", () => {
  assert.deepEqual(termsOfJob("weather"), ["weather"]);
  assert.deepEqual(termsOfJob("web search for papers"), ["search"]);
  assert.deepEqual(termsOfJob("company info"), ["company"]);
  assert.deepEqual(termsOfJob("sec filing lookup"), ["sec filing"]);
  assert.deepEqual(termsOfJob("USD NGN exchange rate"), ["exchange rate"]);
});

test("NGN listing ranks before listing without NGN for same FX job", () => {
  const job = jobOf("USD NGN exchange rate");
  const withNgn = row("/api/fx", "US dollar to Nigerian naira NGN exchange rate", 10, 10, "a");
  const without = row("/api/fx", "Generic FX converter", 10, 10, "b");
  const ranked = rankFindAlternatives([without, withNgn], null, 3, job, null).alternatives;
  assert.equal(ranked[0]!.observatoryId, "a");
  // 語の一部（engngn の中の ngn）では先にしない。為替でも値段でもない文の記号は読まない。
  const part = row("/api/fx", "engngn exchange rate", 10, 10, "c");
  assert.equal(namesSymbol(part, "ngn"), false);
  assert.equal(rankFindAlternatives([part, withNgn], null, 3, job, null).alternatives[0]!.observatoryId, "a");
  assert.equal(jobOf("weather in USD").symbols, undefined);
});

test("90 日の読みでも、30 日の中で試した掲載は戻さない", async () => {
  const at = (lastAttemptAt: string, id: string) => ({ ...row("/api/company-financials", "Company income statement", 9, 10, id), lastAttemptAt });
  const answer = async (...listings: FindListing[]) =>
    (await (await handleFind(new Request("https://vet402.com/api/v1/find?q=Toyota%20financials"), {
      findAlternatives: async (_l, _n, ctx) => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: ctx?.windowDays === 90 ? listings : [] }),
    }, { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true })).json());
  const mixed = await answer(at("2026-12-01T00:00:00.000Z", "recent"), at("2026-11-01T00:00:00.000Z", "old"));
  assert.deepEqual(mixed.alternatives.map((a: { observatory_id?: string; record_url: string }) => a.record_url.split("/").pop()), ["old"]);
  assert.equal(mixed.window_days, 90);
  const none = await answer(at("2026-12-01T00:00:00.000Z", "recent"));
  assert.equal(none.alternatives.length, 0);
  assert.equal(none.window_note, undefined);
  assert.equal(none.window_days, 30);
});

test("記号の順番は無料の答えだけ。有料の答えは今までの順", async () => {
  const withNgn = row("/b/exchange-rate", "NGN exchange rate", 10, 10, "b");
  const without = row("/a/exchange-rate", "exchange rate", 10, 10, "a");
  const first = async (free: boolean) => {
    const res = await handleFind(new Request("https://vet402.com/x?q=USD%20NGN%20exchange%20rate"), { findAlternatives: async () => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: [without, withNgn] }) }, free ? { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true } : {});
    return (await res.json()).alternatives[0].url;
  };
  assert.equal(await first(true), withNgn.url);
  assert.equal(await first(false), without.url);
});

test("90-day read runs only when 30-day pool is empty and not filtered", async () => {
  const financial = row("/api/company-financials", "Company income statement and balance sheet", 9, 10, "fin");
  const likePlan = readPlanOfJob(jobOf("5 years of Toyota financials"));
  assert.ok(likePlan.likes.length > 0);
  const like = likePlan.likes[0]!;
  const reads: { windowDays?: number }[] = [];
  const trackDeps = {
    findAlternatives: async (_l: string, _limit: number, ctx?: { windowDays?: number }) => {
      reads.push({ windowDays: ctx?.windowDays });
      if (ctx?.windowDays === FIND_FALLBACK_WINDOW_DAYS) {
        return { fetchedAt: "2026-12-20T00:00:00.000Z", listings: [{ ...financial, lastAttemptAt: "2026-11-01T00:00:00.000Z" }] };
      }
      return { fetchedAt: "2026-12-20T00:00:00.000Z", listings: [] };
    },
  };
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=5%20years%20of%20Toyota%20financials"), trackDeps, {
    allowLimit: true,
    completeUrl: true,
    shortRule: true,
    lookBack: true,
  });
  const body = await res.json();
  assert.equal(body.window_days, FIND_FALLBACK_WINDOW_DAYS);
  assert.ok(body.window_note);
  const text = shortFindText(body, "5 years of Toyota financials", false);
  assert.match(text, /Each delivered to vet402 in the last 90 days\. No seller for this job could be listed from the last 30 days/);
  assert.match(text, /9 of 10 paid tests delivered in 90 days/);
  assert.match(text, /may have had no confirmed payment/);
  assert.doesNotMatch(text, /0 of 0|delivered in 30 days|in the last 30 days\. This list/);
  assert.match(body.rule, /in the last 90 days/);
  assert.match(body.fewer_than_limit ?? "the last 90 days", /the last 90 days/);
  assert.equal(body.alternatives.length, 1);
  assert.equal(body.alternatives[0].delivered_30d, 0);
  assert.equal(body.alternatives[0].delivered_90d, 9);
  // 届いた日が読めない時は書かない（試した日を届いた日にしない）。読める時は pg の試験が見る。
  assert.ok(!("last_delivered_at" in body.alternatives[0]));
  assert.equal(body.alternatives[0].delivered_rate, "9 of 10 in 90 days");
  assert.equal(reads.filter((r) => (r.windowDays ?? FIND_WINDOW_DAYS) === FIND_WINDOW_DAYS).length, 1);
  assert.equal(reads.filter((r) => r.windowDays === FIND_FALLBACK_WINDOW_DAYS).length, 1);
});

test("30-day hits skip 90-day read", async () => {
  const like = readPlanOfJob(jobOf("smart money flows")).likes[0]!;
  const smart = row("/api/x402/whale-flow", "Smart money whale flow tracker", 10, 10);
  const reads: { windowDays?: number }[] = [];
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=smart%20money%20flows"), {
    findAlternatives: async (_l, _limit, ctx) => {
      reads.push({ windowDays: ctx?.windowDays });
      return { fetchedAt: "2026-12-20T00:00:00.000Z", listings: [smart] };
    },
    listingDetails: async () => new Map(),
  }, { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true });
  const body = await res.json();
  assert.equal(body.window_days, FIND_WINDOW_DAYS);
  assert.ok(body.alternatives.length >= 1);
  assert.equal(reads.filter((r) => r.windowDays === FIND_FALLBACK_WINDOW_DAYS).length, 0);
});

test("pay_with filter empty does not widen window", async () => {
  const reads: { windowDays?: number }[] = [];
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&pay_network=eip155:8453&max_usd=0.001"),
    {
      findAlternatives: async (_l, _limit, ctx) => {
        reads.push({ windowDays: ctx?.windowDays });
        return { fetchedAt: "2026-12-20T00:00:00.000Z", listings: [] };
      },
    },
    { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true },
  );
  await res.json();
  assert.equal(reads.filter((r) => r.windowDays === FIND_FALLBACK_WINDOW_DAYS).length, 0);
});

test("paid find answer is stable across repeated calls", async () => {
  const w = row("/v1/weather", "Weather forecast", 10, 10);
  const deps = { findAlternatives: async () => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: [w] }) };
  const url = "https://vet402.com/api/v1/paid/find?q=weather";
  const a = await handleFind(new Request(url), deps);
  const b = await handleFind(new Request(url), deps);
  assert.equal(await a.text(), await b.text());
});

test("used car job stays empty with closest_jobs hint", async () => {
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=used%20car%20dealership%20business%20data%20United%20States"), {
    findAlternatives: async () => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: [] }),
  }, { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true });
  const body = await res.json();
  assert.equal(body.alternatives.length, 0);
  assert.equal(body.query_terms.length, 0);
  assert.equal(body.no_match.reason, "no_use_read");
  assert.ok(Array.isArray(body.no_match.closest_jobs));
});

test("FDUSD price fits token price listing", () => {
  const job = jobOf("FDUSD price");
  const fit = listingFit(row("/v1/token-price", "FDUSD stablecoin price oracle", 10, 10), job);
  assert.equal(fit.kind, "full");
});

test("30 日の候補が BLOCK で消えた時は広げない", async () => {
  const windows: (number | undefined)[] = [];
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=Toyota%20financials"), {
    findAlternatives: async (_l, _n, ctx) => {
      windows.push(ctx?.windowDays);
      return { fetchedAt: "2026-12-20T00:00:00.000Z", listings: [row("/api/company-financials", "Company income statement", 9, 10)] };
    },
    checkRows: async (batch) => new Map(batch.map((b) => [b.observatoryId, { recommendation: "BLOCK", reason_codes: ["l0_fail"], checked_at: "2026-12-20T00:00:00.000Z" }])) as never,
  }, { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true });
  const body = await res.json();
  assert.equal(body.alternatives.length, 0);
  assert.equal(body.excluded_block, 1);
  assert.ok(!windows.includes(90));
});

test("90 日も 0 件なら 30 日の答えのまま。90 日側の BLOCK の数は出さない", async () => {
  const old = { ...row("/api/company-financials", "Company income statement", 2, 2), lastAttemptAt: "2026-10-20T00:00:00.000Z" };
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=Toyota%20financials"), {
    findAlternatives: async (_l, _n, ctx) => ({ fetchedAt: "2026-12-20T00:00:00.000Z", listings: ctx?.windowDays === 90 ? [old] : [] }),
    checkRows: async (batch) => new Map(batch.map((b) => [b.observatoryId, { recommendation: "BLOCK", reason_codes: ["l0_fail"], checked_at: "2026-12-20T00:00:00.000Z" }])) as never,
  }, { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true });
  const body = await res.json();
  assert.equal(body.window_days, 30);
  assert.equal(body.window_note, undefined);
  assert.ok(!body.excluded_block);
});

test("後から足した用途は、今まで読めていた文の読み方を変えない", () => {
  for (const [q, terms] of [["NFT whale", ["nft"]], ["company info", ["company"]], ["BTC price", ["bitcoin price"]], ["sec filing lookup", ["sec filing"]]] as const) assert.deepEqual(termsOfJob(q), terms, q);
  assert.deepEqual(termsOfJob("company financials"), ["company financials"]);
  assert.deepEqual(termsOfJob("5 years of Toyota financials"), ["company financials"]);
  assert.deepEqual(termsOfJob("smart money flows"), ["smart money"]);
});

test("90 日を読み直すのは、絞り込みの無い無料の仕事の文で、BLOCK で外した店が無い時だけ", () => {
  const may = (over: Partial<Record<"short" | "basis" | "pay" | "call" | "filter" | "block" | "phrase" | "rows", unknown>> = {}) => {
    const v = { short: true, basis: "q", pay: null, call: null, filter: false, block: 0, phrase: false, rows: 0, ...over };
    return findMayUseFallbackWindow(v.short as boolean, v.basis as string, v.pay as never, v.call as never, v.filter as boolean, v.block as number, v.phrase as boolean, v.rows as number);
  };
  assert.equal(may(), true);
  for (const over of [{ short: false }, { basis: "url" }, { pay: {} }, { call: {} }, { filter: true }, { block: 1 }, { phrase: true }, { rows: 1 }]) assert.equal(may(over), false, JSON.stringify(over));
});

test("J16 company beside words of a financial statement is company financials, and brings in no other added use", () => {
  for (const q of ["company financials", "company balance sheet", "company cash flow", "company income statement", "company fundamental", "company whale financials", "company liquidity pool financials"]) {
    assert.deepEqual(termsOfJob(q), ["company financials"], q);
  }
  for (const q of ["company info", "company whale", "company liquidity pool"]) assert.deepEqual(termsOfJob(q), ["company"], q);
});

test("90 日を読むのは lookBack を渡す入口だけ。渡すのは GET /api/v1/find だけ", async () => {
  const windows: (number | undefined)[] = [];
  const deps = { findAlternatives: async (_l: string, _n: number, ctx?: { windowDays?: number }) => { windows.push(ctx?.windowDays); return { fetchedAt: "2026-12-20T00:00:00.000Z", listings: [] }; } };
  const ask = (options: object) => handleFind(new Request("https://vet402.com/api/v1/find?q=smart%20money%20flows"), deps, options);
  await ask({ allowLimit: true, completeUrl: true, shortRule: true });
  assert.ok(windows.length > 0 && !windows.includes(FIND_FALLBACK_WINDOW_DAYS));
  await ask({ allowLimit: true, completeUrl: true, shortRule: true, lookBack: true });
  assert.ok(windows.includes(FIND_FALLBACK_WINDOW_DAYS));
  const passes = (p: string) => /lookBack: true/.test(readFileSync(p, "utf8"));
  assert.deepEqual(["src/app/api/v1/find/route.ts", "src/app/api/v1/paid/find/route.ts", "src/lib/discovery-api/search.ts", "src/lib/mcp/tools.ts"].map(passes), [true, false, false, false]);
});
