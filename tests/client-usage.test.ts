// ============================================================
// client_usage_daily の記帳（2026-10-07・2026-10-11 に鍵なしの全部へ）— DB を持ち込まない側。
//
//  1. どの UA も、少数の決まった名前（配布物の `<名前>/<版>`・`<名前>/other`・self-monitor・crawler・site・browser・other）
//     のどれかに寄る。UA の文字列そのものは値にならない
//  2. 自社の監視（先頭の名前が SELF_MONITOR_NAMES にある UA・`kizuna-` で始まる UA）は self-monitor。表に無い
//     `vet402-<何か>` は other。vet402 リポが名乗る `vet402-` の UA は全部、表か配布物にある（リポを走査して固定）
//  3. 書く値は日・client・route と 1 だけ（UA の残り・Referer・IP・鍵は渡らない）
//  4. Authorization ヘッダが付いた呼び出しは予約しない（鍵なしの数に入れない）
//  5. DB が投げても（同期でも非同期でも）記帳は外へ投げない
// 本物の DB とルートを通す検査は tests/client-usage.pg.test.ts。
// ============================================================
import { readFileSync } from "node:fs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import {
  BROWSER_CLIENT,
  CRAWLER_CLIENT,
  DISTRIBUTED_CLIENTS,
  FIXED_CLIENTS,
  HERMES_OTHER_VERSION,
  OTHER_CLIENT,
  SELF_MONITOR_CLIENT,
  SELF_MONITOR_NAMES,
  SITE_CLIENT,
  clientUsageLabel,
  clientUsageOverflowLabel,
  isKeylessRequest,
  isOwnPageRequest,
  RATE_LIMITED_CLIENT,
  recordClientUsage,
  recordRateLimitedClientUsage,
  upsertClientUsage,
} from "@/lib/api/client-usage";

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
});

test("clientUsageLabel: vet402-hermes/ は版だけを残す（配布物）", () => {
  assert.equal(clientUsageLabel("vet402-hermes/0.1.0"), "vet402-hermes/0.1.0");
  assert.equal(clientUsageLabel("vet402-hermes/0.2.0 (+https://github.com/kzmttkc/vet402-hermes)"), "vet402-hermes/0.2.0");
  assert.equal(clientUsageLabel("vet402-hermes/1.0.0; python-httpx/0.27"), "vet402-hermes/1.0.0");
  // 版は数字 3 組の semver だけ。プレリリース・自由な文字列・4 桁は other
  assert.equal(clientUsageLabel("vet402-hermes/0.2.0-rc.1"), HERMES_OTHER_VERSION);
  assert.equal(clientUsageLabel("vet402-hermes/abc"), HERMES_OTHER_VERSION);
  assert.equal(clientUsageLabel("vet402-hermes/1000.0.0"), HERMES_OTHER_VERSION);
  assert.equal(clientUsageLabel("vet402-hermes/0.1"), HERMES_OTHER_VERSION);
  // 版の形でないもの・長すぎる版は版の文字列を保存しない
  assert.equal(clientUsageLabel("vet402-hermes/"), HERMES_OTHER_VERSION);
  assert.equal(clientUsageLabel("vet402-hermes/<script>"), HERMES_OTHER_VERSION);
  assert.equal(clientUsageLabel("vet402-hermes/0.1.0?q=https://example.com/x"), HERMES_OTHER_VERSION);
  assert.equal(clientUsageLabel(`vet402-hermes/${"1".repeat(33)}`), HERMES_OTHER_VERSION);
  // 配布物の名前は先頭に完全一致するときだけ（大文字・途中・別名は配布物にしない）
  assert.equal(clientUsageLabel("VET402-HERMES/0.1.0"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("Mozilla/5.0 vet402-hermes/0.1.0"), BROWSER_CLIENT);
  assert.equal(clientUsageLabel("vet402-hermes-fork/0.1.0"), OTHER_CLIENT);
});

test("clientUsageLabel: vet402-sdk/ と vet402-mcp/ も配布物（パッケージが名乗り始めた版からここに入る）", () => {
  assert.deepEqual([...DISTRIBUTED_CLIENTS], [
    "vet402-hermes",
    "vet402-sdk",
    "vet402-mcp",
    "innovation-lab-vet402-check",
    "olas-mech-vet402-check",
    "roma-mcp-x402-check",
    "near-x402-pay-vet402-check",
    "game-vet402-check",
    "elizaos-plugin-vet402-check",
    "vet402-codex",
    "vet402-n8n",
    "vet402-opencode",
    "vet402-openclaw",
    "vet402-solana-agent-kit",
    "vet402-crewai",
    "vet402-copilot",
    "vet402-cline",
    "vet402-goat",
    "vet402-agents",
    "vet402-openhands",
    "vet402-qwen-code",
  ]);
  for (const name of DISTRIBUTED_CLIENTS) assert.equal(clientUsageLabel(`${name}/0.1.1`), `${name}/0.1.1`);
  assert.equal(clientUsageLabel("roma-mcp-x402-check/0.1"), "roma-mcp-x402-check/other");
  // 名前の一部だけ同じものは別物
  assert.equal(clientUsageLabel("game-vet402-check-fork/0.1.0"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("vet402-sdk/0.5.0 (+https://vet402.com)"), "vet402-sdk/0.5.0");
  assert.equal(clientUsageLabel("vet402-sdk/0.6.0"), "vet402-sdk/0.6.0");
  assert.equal(clientUsageLabel("vet402-mcp/0.9.0"), "vet402-mcp/0.9.0");
  assert.equal(clientUsageLabel("vet402-mcp/0.9.0; node"), "vet402-mcp/0.9.0");
  assert.equal(clientUsageLabel("vet402-sdk/next"), "vet402-sdk/other");
  assert.equal(clientUsageLabel("vet402-mcp/1.0.0-beta.1"), "vet402-mcp/other");
  // 名前の途中までの一致は配布物にしない
  assert.equal(clientUsageLabel("vet402-sdk-python/0.1.0"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("vet402-mcp-server/0.9.0"), OTHER_CLIENT);
});

test("clientUsageLabel: 自社の監視は self-monitor（リポにある自社の UA を全部当てる）", () => {
  // vet402 リポ: scripts/surface-consistency-canary.ts（鍵なしで resolve と decision を毎日呼ぶ）・scripts/claims-canary.ts ほか
  // Takeshi_Automation の scripts/: `kizuna-<名前>/1` と `vet402-<名前>/1.0`
  for (const ua of [
    "vet402-surface-consistency-canary",
    "vet402-erc8004-check-canary",
    "vet402-claims-canary",
    "vet402-state-snapshot/1.0",
    "vet402-weekly-facts/1.0",
    "vet402-gtm-weekly/1.0",
    "vet402-payer-balance/1.1 (+https://vet402.com/observatory/methodology)",
    "vet402-rwa-page/1.0",
    "vet402-verifier/0.1 (+https://vet402.com)",
    "vet402-observatory-l1/1.0 (+https://vet402.com/observatory/methodology)",
    "kizuna-grant-figures/1",
    "kizuna-surface-scan/1 (+https://vet402.com)",
    "kizuna-l1-canary/1",
    "kizuna-ethonline-status/1",
    "vet402-skill-live",
  ]) {
    assert.equal(clientUsageLabel(ua), SELF_MONITOR_CLIENT, ua);
  }
  // skill-live を self-monitor にしても、外の SDK の UA は配布物のまま（other にも self-monitor にも寄せない）
  assert.equal(clientUsageLabel("vet402-sdk/0.10.11"), "vet402-sdk/0.10.11");
  assert.notEqual(clientUsageLabel("vet402-sdk/0.10.11"), SELF_MONITOR_CLIENT);
  assert.notEqual(clientUsageLabel("vet402-sdk/0.10.11"), OTHER_CLIENT);
  // 先頭の名前の完全一致だけ（版や括弧が続いてもよい。名前が長い・短いものは自社にしない）
  assert.equal(clientUsageLabel("vet402-claims-canary/2.0 (ci)"), SELF_MONITOR_CLIENT);
  assert.equal(clientUsageLabel("vet402-claims-canary;x"), SELF_MONITOR_CLIENT);
  assert.equal(clientUsageLabel("vet402-claims-canary-x"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("vet402-claims"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("vet402-observatory-l2/1.0"), OTHER_CLIENT);
  // 表に無い `vet402-<何か>` は自社とは限らない（第三者が vet402 を使う道具にそう名付け得る）ので other
  assert.equal(clientUsageLabel("vet402-langchain/0.1.0"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("vet402-"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("vet402"), OTHER_CLIENT);
  // 先頭でなければ自社にしない
  assert.equal(clientUsageLabel("curl/8.7.1 vet402-claims-canary"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("curl/8.7.1 kizuna-grant-figures/1"), OTHER_CLIENT);
});

test("vet402 リポが名乗る `vet402-` の UA は全部、self-monitor か配布物に寄る（足し忘れを落とす）", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const roots = ["scripts", "src", ".github", "packages/sdk/src", "packages/mcp-server/src", "packages/middleware/src", "packages/rwa/src", "packages/rwa/scripts"];
  const files: string[] = [];
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (e === "node_modules" || e === "dist" || e === ".next") continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs|js|py|sh|yml|yaml)$/.test(e)) files.push(p);
    }
  };
  for (const r of roots) walk(r);
  assert.ok(files.length > 100, `走査が空に近い: ${files.length}`);
  // UA として書かれた `vet402-<名前>`: 引用符の直後で、版（/数字）が続くか、user-agent / UA の行にあるもの
  const found = new Map<string, string>();
  for (const f of files) {
    if (f === join("src", "lib", "api", "client-usage.ts")) continue; // 表そのもの
    const lines = readFileSync(f, "utf8").split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/["'`](vet402-[a-z0-9-]*[a-z0-9])(\/\d)?/g)) {
        if (!m[2] && !/user-agent|\bUA\b|USER_AGENT/i.test(line)) continue;
        if (!found.has(m[1])) found.set(m[1], `${f}:${i + 1}`);
      }
    });
  }
  // 計器が見えていること: 毎日この 2 つの口を呼ぶカナリアと、公開している測定の UA を拾えている
  for (const must of [
    "vet402-surface-consistency-canary",
    "vet402-erc8004-check-canary",
    "vet402-claims-canary",
    "vet402-observatory-l0",
    "vet402-observatory-l1",
    "vet402-observatory-nearai",
    "vet402-sdk",
  ]) {
    assert.ok(found.has(must), `走査が ${must} を拾えていない`);
  }
  const distributed = DISTRIBUTED_CLIENTS as readonly string[];
  const unregistered = [...found].filter(([name]) => !distributed.includes(name) && !SELF_MONITOR_NAMES.includes(name));
  assert.deepEqual(unregistered, [], "src/lib/api/client-usage.ts の SELF_MONITOR_NAMES か DISTRIBUTED_CLIENTS に足す");
  for (const [name] of found) {
    const label = clientUsageLabel(`${name}/1.0.0 (+https://vet402.com)`);
    assert.ok(label === SELF_MONITOR_CLIENT || distributed.some((d) => label === `${d}/1.0.0`), `${name} → ${label}`);
  }
  // 表の名前は互いに重ならない（配布物と自社の両方に同じ名前を置かない）
  for (const name of SELF_MONITOR_NAMES) assert.ok(!distributed.includes(name), name);
});

test("clientUsageLabel: crawler・site・browser・other", () => {
  const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
  assert.equal(clientUsageLabel(chrome), BROWSER_CLIENT);
  assert.equal(clientUsageLabel(chrome, true), SITE_CLIENT);
  // crawler はブラウザの形でも、自サイトの頁の中でも crawler
  const googlebot = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
  assert.equal(clientUsageLabel(googlebot), CRAWLER_CLIENT);
  assert.equal(clientUsageLabel(googlebot, true), CRAWLER_CLIENT);
  assert.equal(clientUsageLabel("GPTBot/1.2"), CRAWLER_CLIENT);
  assert.equal(clientUsageLabel("ClaudeBot/1.0; +claudebot@anthropic.com"), CRAWLER_CLIENT);
  assert.equal(clientUsageLabel("Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)"), CRAWLER_CLIENT);
  assert.equal(clientUsageLabel("Scrapy/2.11 (+https://scrapy.org) spider"), CRAWLER_CLIENT);
  // other: UA 無し・道具の既定の UA（SDK と MCP サーバは Node の fetch の既定 `node`）
  assert.equal(clientUsageLabel(null), OTHER_CLIENT);
  assert.equal(clientUsageLabel(undefined), OTHER_CLIENT);
  assert.equal(clientUsageLabel(""), OTHER_CLIENT);
  assert.equal(clientUsageLabel("node"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("curl/8.7.1"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("python-httpx/0.27.0"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("Python-urllib/3.12"), OTHER_CLIENT);
  // ownPage はブラウザの UA のときだけ効く（ヘッダを足すだけで site にはならない）
  assert.equal(clientUsageLabel("curl/8.7.1", true), OTHER_CLIENT);
  assert.equal(clientUsageLabel("vet402-hermes/0.1.0", true), "vet402-hermes/0.1.0");
});

test("clientUsageLabel: 返る値は決まった名前だけ（UA の文字列そのものは値にならない）", () => {
  const allowed = (v: string) => FIXED_CLIENTS.includes(v) || /^vet402-(hermes|sdk|mcp)\/(\d{1,3}\.\d{1,3}\.\d{1,3}|other)$/.test(v);
  const samples = [
    "vet402-sdk/" + "9".repeat(400),
    "vet402-mcp/1.2.3/../../etc",
    "x".repeat(10_000),
    "secret-internal-agent/9.9.9 (token=abc123; user=alice@example.com)",
    "https://example.com/?q=private",
    "vet402-" + "a".repeat(5_000),
    "kizuna-\n\r\t",
    "Mozilla/" + "z".repeat(5_000),
    "bot",
    "\u0000\u0001",
    "vet402-hermes/0.1.0\nself-monitor",
    "self-monitor",
    "browser",
    "site",
    // 512 文字より後ろは読まない（後ろに bot があっても crawler にしない）
    "curl/8.7.1 " + " ".repeat(600) + "bot",
  ];
  for (const ua of samples) {
    for (const own of [false, true]) {
      const v = clientUsageLabel(ua, own);
      assert.ok(allowed(v), `${JSON.stringify(ua.slice(0, 40))} → ${v}`);
    }
  }
  assert.equal(clientUsageLabel("curl/8.7.1 " + " ".repeat(600) + "bot"), OTHER_CLIENT);
  assert.equal(clientUsageLabel("self-monitor"), OTHER_CLIENT);
  // 2026-12-13: keyless_limit_ref_key・keyless_limit_paid_same_day を足した（プライバシーポリシーの列挙も要る）。
  // 2026-12-14: keyless_daily_limit_reached を足した（プライバシーポリシーの列挙にも足した）。
  assert.equal(FIXED_CLIENTS.length, 10);
});

test("clientUsageOverflowLabel: 配布物の版は <名前>/other、決まった名前は自分自身", () => {
  assert.equal(clientUsageOverflowLabel("vet402-hermes/0.1.0"), HERMES_OTHER_VERSION);
  assert.equal(clientUsageOverflowLabel(HERMES_OTHER_VERSION), HERMES_OTHER_VERSION);
  assert.equal(clientUsageOverflowLabel("vet402-sdk/0.6.0"), "vet402-sdk/other");
  assert.equal(clientUsageOverflowLabel("vet402-mcp/0.9.0"), "vet402-mcp/other");
  assert.equal(clientUsageOverflowLabel("vet402-mcp/other"), "vet402-mcp/other");
  for (const fixed of FIXED_CLIENTS) assert.equal(clientUsageOverflowLabel(fixed), fixed);
  // 表に無い名前が渡っても、その文字列を寄せ先にしない
  assert.equal(clientUsageOverflowLabel("anything/1.0.0"), OTHER_CLIENT);
  assert.equal(clientUsageOverflowLabel("anything"), OTHER_CLIENT);
});

test("isOwnPageRequest: Sec-Fetch-Site: same-origin か、Referer が自サイト", () => {
  assert.equal(isOwnPageRequest(new Headers({ "sec-fetch-site": "same-origin" })), true);
  assert.equal(isOwnPageRequest(new Headers({ "sec-fetch-site": "Same-Origin " })), true);
  assert.equal(isOwnPageRequest(new Headers({ referer: "https://vet402.com/sellers/example.com" })), true);
  assert.equal(isOwnPageRequest(new Headers({ referer: "https://www.vet402.com/" })), true);
  assert.equal(isOwnPageRequest(new Headers({ "sec-fetch-site": "cross-site" })), false);
  assert.equal(isOwnPageRequest(new Headers({ "sec-fetch-site": "none" })), false);
  assert.equal(isOwnPageRequest(new Headers({ "sec-fetch-site": "cross-site", referer: "https://example.com/?u=https://vet402.com/" })), false);
  assert.equal(isOwnPageRequest(new Headers({ referer: "https://vet402.com.example.net/" })), false);
  assert.equal(isOwnPageRequest(new Headers({ referer: "not a url" })), false);
  assert.equal(isOwnPageRequest(new Headers({ referer: `https://vet402.com/${"a".repeat(3000)}` })), false);
  assert.equal(isOwnPageRequest(new Headers()), false);
});

test("recordRateLimitedClientUsage: 常に rate_limited で route だけ書く", async () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      seen.push(JSON.stringify(q));
      return { rows: [] };
    },
  });
  recordRateLimitedClientUsage("rest:check");
  assert.equal(tasks.length, 1);
  await tasks[0]();
  assert.match(seen[0], /client_usage_daily/);
  assert.match(seen[0], new RegExp(`"${RATE_LIMITED_CLIENT}"`));
  assert.match(seen[0], /"rest:check"/);
  assert.doesNotMatch(seen[0], /user-agent|x-forwarded/i);
});

test("recordClientUsage: どの UA でも応答後の処理を 1 つ予約する（UA 無しも other で数える）", () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  recordClientUsage(new Headers({ "user-agent": "curl/8.7.1" }), "resolve");
  recordClientUsage(new Headers(), "decision");
  recordClientUsage(new Headers({ "user-agent": "vet402-hermes/0.1.0" }), "resolve");
  assert.equal(tasks.length, 3);
});

test("recordClientUsage: Authorization ヘッダが付いた呼び出しは予約しない（鍵なしの数に入れない）", () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  // 鍵が正しいかは見ない（resolve は鍵を検証しない）。付いていれば鍵なしではない
  recordClientUsage(new Headers({ "user-agent": "node", authorization: "Bearer vk_live_secret" }), "resolve");
  recordClientUsage(new Headers({ "user-agent": "vet402-hermes/0.1.0", authorization: "Bearer x" }), "decision");
  recordClientUsage(new Headers({ "user-agent": "curl/8.7.1", authorization: "Basic abc" }), "resolve");
  assert.equal(tasks.length, 0);
  assert.equal(isKeylessRequest(new Headers({ authorization: "Bearer x" })), false);
  // 空・空白だけの Authorization は鍵なし（decision ルートの admit と同じ見方）
  assert.equal(isKeylessRequest(new Headers()), true);
  assert.equal(isKeylessRequest(new Headers({ authorization: "" })), true);
  assert.equal(isKeylessRequest(new Headers({ authorization: "   " })), true);
  recordClientUsage(new Headers({ "user-agent": "node", authorization: "  " }), "resolve");
  assert.equal(tasks.length, 1);
});

test("recordClientUsage: network が渡るとき client_usage_daily_network にも足す", async () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      seen.push(JSON.stringify(q));
      return { rows: [] };
    },
  });
  recordClientUsage(new Headers({ "user-agent": "vet402-hermes/0.1.0" }), "decision", "eip155:8453");
  assert.equal(tasks.length, 1);
  await tasks[0]();
  assert.equal(seen.length, 2);
  assert.match(seen[0], /client_usage_daily/);
  assert.match(seen[1], /client_usage_daily_network/);
  assert.match(seen[1], /eip155:8453/);
  recordClientUsage(new Headers({ "user-agent": "curl/8.7.1" }), "resolve");
  await tasks[1]();
  assert.equal(seen.length, 3);
  assert.doesNotMatch(seen[2], /client_usage_daily_network/);
});

test("recordClientUsage: 書く値は日・client・route と 1 だけ（URL や IP は渡らない）", async () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      seen.push(JSON.stringify(q));
      return { rows: [] };
    },
  });
  recordClientUsage(
    new Headers({ "user-agent": "vet402-hermes/0.1.0", "x-forwarded-for": "203.0.113.7", cookie: "session=vk_live_secret" }),
    "decision",
  );
  assert.equal(tasks.length, 1);
  await tasks[0]();
  assert.equal(seen.length, 1);
  assert.match(seen[0], /client_usage_daily/);
  assert.match(seen[0], /vet402-hermes\/0\.1\.0/);
  assert.match(seen[0], /"decision"/);
  assert.doesNotMatch(seen[0], /203\.0\.113\.7/);
  assert.doesNotMatch(seen[0], /vk_live_secret/);
});

test("recordClientUsage: UA の生の文字列と Referer は SQL にもパラメータにも渡らない", async () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      seen.push(JSON.stringify(q));
      return { rows: [] };
    },
  });
  const cases: Array<[Record<string, string>, string]> = [
    [{ "user-agent": "AcmeAgent/7.7.7 (build 4242; contact ops@acme.example)" }, OTHER_CLIENT],
    [{ "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/131.0 UniqueMarker", "sec-fetch-site": "cross-site", referer: "https://partner.example/page?id=9" }, BROWSER_CLIENT],
    [{ "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/131.0 UniqueMarker", referer: "https://vet402.com/sellers/secret-host.example" }, SITE_CLIENT],
    [{ "user-agent": "vet402-surface-consistency-canary" }, SELF_MONITOR_CLIENT],
    [{ "user-agent": "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)" }, CRAWLER_CLIENT],
  ];
  for (const [h] of cases) recordClientUsage(new Headers(h), "resolve");
  assert.equal(tasks.length, cases.length);
  for (const task of tasks) await task();
  // 2026-12-07（Takeshi 承認「記録する」）: browser だけ client_referer_daily への 2 本目の書き込みがあり、
  // そこに渡るのは呼んだ頁のホスト名だけ（パス・クエリ・UA は渡らない）。
  const usage = seen.filter((q) => q.includes("client_usage_daily"));
  const referer = seen.filter((q) => q.includes("client_referer_daily"));
  assert.equal(usage.length, cases.length);
  assert.equal(referer.length, 1);
  cases.forEach(([, label], i) => {
    assert.ok(usage[i].includes(`"${label}"`), `${label}: ${usage[i]}`);
    assert.doesNotMatch(usage[i], /AcmeAgent|4242|acme\.example|Mozilla|Firefox|UniqueMarker|partner\.example|secret-host|surface-consistency|AhrefsBot|ahrefs/);
  });
  assert.ok(referer[0].includes('"partner.example"'), referer[0]);
  assert.doesNotMatch(referer[0], /page\?id=9|id=9|https:\/\/partner|Mozilla|Firefox|UniqueMarker|secret-host|vet402\.com/);
});

test("upsertClientUsage: DB が投げても外へ投げない（非同期の失敗・同期の失敗・DB 未設定）", async () => {
  __setDbForTests({
    execute: async () => {
      throw new Error('relation "client_usage_daily" does not exist');
    },
  });
  assert.equal(await upsertClientUsage("vet402-hermes/0.1.0", "resolve"), undefined);
  __setDbForTests({
    execute: () => {
      throw new Error("sync failure");
    },
  });
  assert.equal(await upsertClientUsage("vet402-hermes/0.1.0", "resolve"), undefined);
  __setDbForTests(null);
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.equal(await upsertClientUsage("vet402-hermes/0.1.0", "resolve"), undefined);
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});

test("プライバシーポリシーがこの表と保存しない値を書いている", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("src/app/legal/privacy/page.tsx", "utf8").replace(/\s+/g, " ");
  assert.match(page, /<code>client_usage_daily<\/code>/);
  assert.match(page, /made without an API key, a count per UTC day, client name and API route/);
  assert.match(page, /<code>client_usage_daily_network<\/code>/);
  assert.match(page, /Since 2026-11-26/);
  // 頁が挙げる名前は、実装が返す名前の全部（配布物の先頭と FIXED_CLIENTS）
  for (const name of DISTRIBUTED_CLIENTS) assert.ok(page.includes(`<code>${name}/</code>`), name);
  for (const name of FIXED_CLIENTS) assert.ok(page.includes(`<code>${name}</code>`), name);
  assert.match(page, /<code>self-monitor<\/code> for the monitoring tools vet402 runs itself/);
  assert.match(page, /vet402 does not store the User-Agent text, the IP address, the URL or query being looked up, or any API key/);
  assert.match(page, /Key-less API call counts are kept without an expiry date/);
  assert.doesNotMatch(page, /Hermes plugin call counts/);
  // 2026-10-28: MCP の入口の route と client の名前も、実装が返すものを全部書く
  const { MCP_USAGE_ROUTES, MCP_CLIENTS } = await import("@/lib/api/client-usage");
  for (const route of MCP_USAGE_ROUTES) assert.ok(page.includes(`<code>${route}</code>`), route);
  for (const name of MCP_CLIENTS) assert.ok(page.includes(`<code>${name}</code>`), name);
  assert.match(page, /the client name an MCP client sends when it connects/);
  // 2026-12-23: 後から足した route は、数え始めた日と一緒に書く
  assert.match(page, /Since 2026-12-23 it also counts calls under the route\{" "\} <code>mcp:gateway_pay_plan<\/code>\./);
});

// ------------------------------------------------------------
// 2026-10-28: MCP の入口（/mcp）。既存の clientUsageLabel を先に通し、other か browser になったものにだけ表を当てる。
// ------------------------------------------------------------
test("MCP の client: self-monitor → MCP の表（grok-bot・cursor・claude・chatgpt・paybox）→ 既存の clientUsageLabel の順", async () => {
  const { mcpClientUsageLabel, MCP_CLIENTS, MCP_USAGE_ROUTES, clientUsageOverflowLabel } = await import("@/lib/api/client-usage");
  const cases: [string | null, string][] = [
    ["Grok/1.0", "grok-bot"],
    ["xai-sand/2 (sand)", "grok-bot"],
    ["sandbox-runner/1", "other"], // 語として独立した sand だけ
    ["Cursor/3.13.0", "cursor"],
    ["cursor-vscode/1.0.0", "cursor"],
    ["claude-ai/0.1.0", "claude"],
    ["Anthropic-MCP/1", "claude"],
    ["openai-mcp/1.0.0", "chatgpt"],
    ["ChatGPT-User", "chatgpt"],
    ["MoonPay PayBox/1", "paybox"],
    ["Mozilla/5.0 (Macintosh) Cursor/3.1", "cursor"], // browser に寄った UA にも当てる
    ["vet402-mcp/0.9.0", "vet402-mcp/0.9.0"], // 配布物は既存どおり
    ["kizuna-mcp-check/1", "self-monitor"],
    ["vet402-surface-consistency-canary/1.0", "self-monitor"],
    ["grok-bot/1.0", "grok-bot"], // bot を含んでも、MCP の表が crawler より先（2026-10-28）
    ["ClaudeBot/1.0", "claude"],
    ["Googlebot/2.1", "crawler"], // 表に当たらないものは既存どおり
    ["kizuna-cursor-check/1", "self-monitor"], // 自分の確認は表より先
    ["curl/8.4.0", "other"],
    [null, "other"],
  ];
  for (const [ua, want] of cases) assert.equal(mcpClientUsageLabel(ua), want, String(ua));
  // 決まった名前は 1 日の種類の上限の外（寄せ先が自分自身）
  for (const c of MCP_CLIENTS) assert.equal(clientUsageOverflowLabel(c), c);
  assert.deepEqual([...MCP_USAGE_ROUTES], [
    "mcp:initialize",
    "mcp:check_x402_seller",
    "mcp:check_my_x402_endpoint",
    "mcp:find_x402_sellers",
    "mcp:safe_pay_plan",
    "mcp:gateway_pay_plan",
  ]);
});

test("mcp:initialize の client: clientInfo と UA から巡回と実行環境を分け、値は決まった名前だけ（2026-11-29）", async () => {
  const { mcpInitializeUsageLabel, MCP_CLIENTS, FIXED_CLIENTS } = await import("@/lib/api/client-usage");
  const cases: [string | null, string | null, string][] = [
    // 実行環境: clientInfo が表に当たる
    ["cursor-vscode/1.0.0", "Cursor/3.13.0", "cursor"],
    ["claude-ai/0.1.0", "Claude-User", "claude"],
    // 実行環境: clientInfo が汎用の名前でも UA が表に当たる
    ["mcp/1.0.0", "Claude-User", "claude"],
    ["mcp-client/1.0.0", "Mozilla/5.0 (compatible; grok-agent/1.0; +https://x.ai)", "grok-bot"],
    // 巡回: UA の語か連絡先 URL
    ["mcp/1.0.0", "SentinelOracle/1.0 (+https://example.com/opt-out; liveness-only, never invokes tools)", "crawler"],
    ["histor/1.0", "histor/1.0 (+https://example.com/#crawler; read-only: discover + tools/list)", "crawler"],
    ["x", "mcptry.com indexer (+https://example.com/about)", "crawler"],
    ["x", "HostedMCPBot/1.0 (+https://example.org/bot)", "crawler"],
    ["Toolquorum-observer/1.0", "node", "crawler"], // clientInfo の語でも当たる
    // 不明: 汎用の HTTP 道具
    ["mcp/1.0.0", "node", "other"],
    ["LlamaIndex/0.12.0", "python-httpx/0.28.1", "other"], // 実行環境の名前の index は巡回にしない
    ["mcp-inspector/0.17.0", "node", "other"],
    ["Deep Research Agent/1.0", "node", "other"],
    ["mcp-index/1.0", "node", "crawler"],
    [null, "python-httpx/0.28.1", "other"],
    [null, null, "other"],
    ["x", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "other"],
    // 自社と配布物は今までどおり
    ["mcp/1.0.0", "kizuna-scout/1.0", "self-monitor"],
    ["vet402-mcp/0.9.0", "node", "vet402-mcp/0.9.0"],
  ];
  for (const [info, ua, want] of cases) assert.equal(mcpInitializeUsageLabel(info, ua), want, `${info} | ${ua}`);
  // 返す値は決まった名前か配布物の版だけ（UA や clientInfo の文字列を返さない）
  for (const [info, ua] of cases) {
    const got = mcpInitializeUsageLabel(info, ua);
    assert.ok(FIXED_CLIENTS.includes(got) || MCP_CLIENTS.includes(got) || /^vet402-(hermes|sdk|mcp)\//.test(got), got);
  }
});

test("MCP の順は mcp:* だけ: resolve・decision の client は今までどおり（bot を含めば crawler）", async () => {
  const { clientUsageLabel, mcpClientUsageLabel } = await import("@/lib/api/client-usage");
  assert.equal(clientUsageLabel("grok-bot/1.0"), "crawler");
  assert.equal(clientUsageLabel("Cursor/3.13.0"), "other");
  assert.equal(mcpClientUsageLabel("grok-bot/1.0"), "grok-bot");
  const route = (await import("node:fs")).readFileSync("src/app/api/v1/resolve/route.ts", "utf8");
  assert.ok(!route.includes("mcpClientUsageLabel"), "resolve の route は MCP の寄せ方を使わない");
});

test("recordClientUsage: client_usage_daily_network の書き込みが失敗しても client_usage_daily は書き、外へ投げない", async () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      const s = JSON.stringify(q);
      seen.push(s);
      if (s.includes("client_usage_daily_network")) throw new Error('relation "client_usage_daily_network" does not exist');
      return { rows: [] };
    },
  });
  recordClientUsage(new Headers({ "user-agent": "vet402-hermes/0.1.0" }), "resolve", "eip155:8453");
  assert.equal(tasks.length, 1);
  await tasks[0]();
  assert.equal(seen.length, 2);
  assert.match(seen[0], /client_usage_daily/);
  assert.match(seen[1], /client_usage_daily_network/);
});

test("resolve と check の公開 JSON に usageNetwork は載せない", () => {
  const resolve = readFileSync("src/app/api/v1/resolve/route.ts", "utf8");
  assert.match(resolve, /const \{ result, usageNetwork \} = await resolveForRoute/);
  assert.match(resolve, /NextResponse\.json\(result/);
  assert.doesNotMatch(resolve, /NextResponse\.json\(\s*\{[^\n]*usageNetwork/);
  const keyless = readFileSync("src/lib/api/keyless-check-route.ts", "utf8");
  assert.doesNotMatch(keyless, /res\.json\([^\)]*usageNetwork/);
  assert.match(keyless, /recordClientUsage\(request\.headers, usageRoute, usage\.network\)/);
  const cache = readFileSync("src/lib/api/check-seller-cache.ts", "utf8");
  assert.match(cache, /GetCheckSellerCached[\s\S]*Promise<CheckSellerOutput>/);
  assert.match(cache, /stripCheckSellerCachedPayload\(payload: CheckSellerCachedPayload\): CheckSellerOutput/);
  const checkHandler = readFileSync("src/lib/api/check-handler.ts", "utf8");
  assert.doesNotMatch(checkHandler, /usageNetwork/);
});

test("usageNetworkFromMatchingListings: 一致する出品が複数チェーンに分かれるときは数えない", async () => {
  const { usageNetworkFromMatchingListings } = await import("@/lib/mcp/tools");
  const url = "https://seller.example/api/item";
  assert.equal(
    usageNetworkFromMatchingListings(
      [
        { resourceUrl: url, network: "eip155:8453" },
        { resourceUrl: url, network: "eip155:42220" },
      ],
      url,
    ),
    null,
  );
  assert.equal(
    usageNetworkFromMatchingListings([{ resourceUrl: url, network: "eip155:8453" }], url),
    "eip155:8453",
  );
  assert.equal(usageNetworkFromMatchingListings([{ resourceUrl: url, network: null }], url), null);
});

test("MCP check_x402_seller: network が分かるとき client_usage_daily_network にも足す", async (t) => {
  const { checkSeller } = await import("@/lib/mcp/tools");
  const { rulesVersionAt } = await import("@/lib/decision/rules-version");
  const rulesVersion = rulesVersionAt(new Date("2026-12-04T23:59:59.000Z"));
  const { recordMcpUsage, mcpClientUsageLabel } = await import("@/lib/api/client-usage");
  // A fresh table of shared recipients, so the check does not add its own refresh to the tasks counted below.
  const { seedPayToHostsCacheForTest, resetPayToHostsCacheForTest } = await import("@/lib/observatory/payto-hosts");
  seedPayToHostsCacheForTest({ as_of: new Date().toISOString(), hostsByPayTo: new Map() }, 0);
  t.after(resetPayToHostsCacheForTest);
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    select: () => ({
      from: () => ({
        where: () => Promise.resolve([]),
      }),
    }),
    execute: async (q: unknown) => {
      seen.push(JSON.stringify(q));
      return { rows: [] };
    },
  });
  const obs = "00000000-0000-0000-0000-000000000099";
  let usageNetwork: string | undefined;
  const out = await checkSeller(
    {
      now: () => new Date("2026-11-26T12:00:00.000Z"),
      resolve: async () => {
        throw new Error("resolveForRoute を使う");
      },
      resolveForRoute: async () => ({
        result: {
          query: { kind: "url", value: "https://api.example.com/x" },
          disclaimer: "",
          resource: {
            observatory_id: obs,
            endpoint_id: obs,
            resource_id: "a".repeat(64),
            canonical_url: "https://api.example.com/x",
            method: "GET",
            payee_id: null,
            catalog_status: "listed",
            first_seen: null,
            last_seen: null,
          },
          endpoints: [],
        },
        usageNetwork: "eip155:8453",
      }),
      captureUsageNetwork: (network) => {
        usageNetwork = network;
      },
      decide: (async () => ({
        recommendation: "ALLOW",
        reason_codes: [],
        reasons: [],
        facts: {
          l0: { status: "pass", observed_at: null, dialect: null, fail_reason: null },
          l1: { n_attempts: 0, n_delivered: 0, n_settled: 0, last_attempt_at: null },
          l2: { status: "undeclared" },
        },
        verified_terms: {
          purchase_id: "p1",
          pay_to: "0x1111111111111111111111111111111111111111",
          asset: "0x" + "aa".repeat(20),
          amount: "1000",
          decimals: 6,
          network: "eip155:42220",
          scheme: "exact",
          protocol: "x402",
          verified_at: "2026-11-26T12:00:00.000Z",
        },
        scoredAt: "2026-11-26T12:00:00.000Z",
        freshness: { l0: null, l1: null, l2: null },
        spending_halted: false,
        evidence_age: null,
        rules_version: rulesVersion,
      })) as never,
      l1Purchases: async () => [],
    },
    { url: "https://api.example.com/x" },
  );
  assert.equal(out.not_in_catalog, false);
  assert.equal(usageNetwork, "eip155:42220");
  recordMcpUsage(mcpClientUsageLabel("vet402-mcp/1.0.0"), "mcp:check_x402_seller", usageNetwork);
  assert.equal(tasks.length, 1);
  await tasks[0]();
  assert.ok(seen.some((s) => s.includes("client_usage_daily_network") && s.includes("eip155:42220")));
});

test("weekly external calls leave out own monitors, the site, crawlers and MCP handshakes; weeks start on UTC Monday (2026-11-27)", async () => {
  const { isExternalUsageRow, utcWeekStart } = await import("@/lib/api/client-usage-public-aggregate");
  assert.equal(utcWeekStart("2026-11-16"), "2026-11-16");
  assert.equal(utcWeekStart("2026-11-22"), "2026-11-16");
  assert.equal(utcWeekStart("2026-11-23"), "2026-11-23");
  assert.equal(isExternalUsageRow("other", "rest:check"), true);
  assert.equal(isExternalUsageRow("cursor", "mcp:check_x402_seller"), true);
  assert.equal(isExternalUsageRow("vet402-sdk/0.7.2", "decision"), true);
  assert.equal(isExternalUsageRow("other", "mcp:initialize"), false);
  assert.equal(isExternalUsageRow("site", "decision"), false);
  assert.equal(isExternalUsageRow("crawler", "decision"), false);
  assert.equal(isExternalUsageRow("Googlebot/2.1", "decision"), false);
  assert.equal(isExternalUsageRow("self-monitor", "rest:check"), false);
});

test("weeklyExternalFromRows sums whole weeks only: a week that starts before the window is left out (2026-11-27)", async () => {
  const { weeklyExternalFromRows, utcWeekStart } = await import("@/lib/api/client-usage-public-aggregate");
  assert.equal(utcWeekStart("2026-01-01"), "2025-12-29");
  const rows = [
    { day: "2026-11-15", client: "other", route: "rest:check", count: 9 },
    { day: "2026-11-16", client: "other", route: "rest:check", count: 5 },
    { day: "2026-11-22", client: "cursor", route: "mcp:check_x402_seller", count: 2 },
    { day: "2026-11-22", client: "other", route: "mcp:initialize", count: 100 },
    { day: "2026-11-23", client: "site", route: "decision", count: 50 },
    { day: "2026-11-23", client: "vet402-sdk/0.7.2", route: "decision", count: 1 },
  ];
  assert.deepEqual(weeklyExternalFromRows(rows, "2026-11-12"), [
    { weekStart: "2026-11-16", externalCalls: 7 },
    { weekStart: "2026-11-23", externalCalls: 1 },
  ]);
});

// 2026-12-06（SAFE_PAY A6）: SDK の safePay は UA `vet402-sdk/<版> safePay`。route を rest:safepay で数え、client は vet402-sdk/<版>。
test("safePay: vet402-sdk/<version> safePay is counted as route rest:safepay, client stays vet402-sdk/<version>", async () => {
  const { isSafePayUserAgent, usageRouteFor, SAFEPAY_USAGE_ROUTE } = await import("@/lib/api/client-usage");
  assert.equal(SAFEPAY_USAGE_ROUTE, "rest:safepay");
  assert.equal(isSafePayUserAgent("vet402-sdk/0.11.0 safePay"), true);
  assert.equal(isSafePayUserAgent("vet402-sdk/0.11.0 safePay/1"), true);
  assert.equal(isSafePayUserAgent("vet402-sdk/0.11.0 node/24 safePay"), true);
  assert.equal(isSafePayUserAgent("vet402-sdk/0.11.0"), false, "pay() and the rest of the SDK stay as they are");
  assert.equal(isSafePayUserAgent("vet402-sdk/0.11.0 safepay"), false, "the token is case-sensitive");
  assert.equal(isSafePayUserAgent("vet402-sdk/0.11.0 safePayX"), false);
  assert.equal(isSafePayUserAgent("vet402-mcp/0.11.0 safePay"), false, "only the SDK");
  assert.equal(isSafePayUserAgent("curl/8 safePay"), false);
  assert.equal(isSafePayUserAgent(null), false);
  assert.equal(usageRouteFor("vet402-sdk/0.11.0 safePay", "rest:check"), "rest:safepay");
  assert.equal(usageRouteFor("vet402-sdk/0.11.0 safePay", "decision"), "rest:safepay");
  assert.equal(usageRouteFor("vet402-sdk/0.11.0 safePay", "resolve"), "rest:safepay");
  assert.equal(usageRouteFor("vet402-sdk/0.11.0", "rest:check"), "rest:check");
  assert.equal(usageRouteFor("vet402-sdk/0.11.0 safePay", "mcp:check_x402_seller"), "mcp:check_x402_seller");
  assert.equal(clientUsageLabel("vet402-sdk/0.11.0 safePay"), "vet402-sdk/0.11.0");

  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      seen.push(JSON.stringify(q));
      return { rows: [] };
    },
  });
  recordClientUsage(new Headers({ "user-agent": "vet402-sdk/0.11.0 safePay" }), "rest:check", "eip155:8453");
  await tasks[0]();
  assert.equal(seen.length, 2);
  assert.match(seen[0], /client_usage_daily/);
  assert.match(seen[0], /vet402-sdk\/0\.11\.0/);
  assert.match(seen[0], /"rest:safepay"/);
  assert.doesNotMatch(seen[0], /"rest:check"/);
  assert.match(seen[1], /client_usage_daily_network/);
  assert.match(seen[1], /"rest:safepay"/);
  // safePay の印が無い SDK の呼び出しは今までどおり。
  recordClientUsage(new Headers({ "user-agent": "vet402-sdk/0.11.0" }), "rest:check");
  await tasks[1]();
  assert.match(seen[2], /"rest:check"/);
  // 鍵つきは数えない（safePay でも）。
  recordClientUsage(new Headers({ "user-agent": "vet402-sdk/0.11.0 safePay", authorization: "Bearer vk_x" }), "rest:check");
  assert.equal(tasks.length, 2);
});

test("safePay calls stay in the public sdk bucket (not added to check or decision)", async () => {
  const { addPublicClientUsageRow, emptyPublicUsageDay } = await import("@/lib/api/client-usage-public-aggregate");
  const slot = addPublicClientUsageRow(emptyPublicUsageDay("2026-12-07"), "vet402-sdk/0.11.0", "rest:safepay", 3);
  assert.equal(slot.sdk, 3);
  assert.equal(slot.check, 0);
  assert.equal(slot.decision, 0);
  assert.equal(slot.otherRoutes, 0);
});
