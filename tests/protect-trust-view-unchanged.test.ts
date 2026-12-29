// The signed trust view, byte by byte. The signature covers every field and Ed25519 is deterministic, so with a fixed key
// and clock one signature stands for the whole body. The values were taken from the code before readOriginTrust was split out.
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { buildSignedTrustScoreView, readOriginTrust } from "@/lib/protect/trust-view";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";

const NOW = Date.parse("2026-12-29T12:00:00.000Z");
const PAY_TO = "0x52E29E0D2AA49bfbfc548c0a9f2196f4aa51f3ea";

beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  process.env.VET402_RESPONSE_SIGNING_KEY = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 7)]).toString("base64");
  resetResponseSigningCacheForTests();
});
afterEach(() => {
  mock.timers.reset();
  delete process.env.VET402_RESPONSE_SIGNING_KEY;
  resetResponseSigningCacheForTests();
});

type Facts = { recommendation: string | null; attempts?: number; delivered?: number; settled?: number };
const asked: unknown[] = [];
function deps(facts: Facts | "missing" | "throws"): CheckSellerDeps {
  return {
    omitManualListOnCheck: true,
    now: () => new Date(NOW),
    resolve: async (url: string, opts: unknown) => {
      asked.push([url, opts]);
      if (facts === "throws") throw new Error("down");
      if (facts === "missing") return { resource: null, endpoints: [] };
      return { resource: { observatory_id: "00000000-0000-0000-0000-000000000001", canonical_url: url, method: "GET" }, endpoints: [] };
    },
    decide: async () => {
      const f = facts as Facts;
      return {
        recommendation: f.recommendation, reason_codes: [], reasons: [],
        facts: {
          l0: { status: "pass", observed_at: null, dialect: null, fail_reason: null },
          l1: { n_attempts: f.attempts ?? 0, n_delivered: f.delivered ?? 0, n_settled: f.settled ?? 0, last_attempt_at: null },
          l2: { status: "undeclared" },
        },
        scoredAt: new Date(NOW).toISOString(), freshness: { l0: null, l1: null, l2: null }, spending_halted: false, evidence_age: null,
      };
    },
    l1Purchases: async () => [],
    sellerPage: {},
    hostExtras: async () => ({}),
  } as unknown as CheckSellerDeps;
}

const CASES: [string, Parameters<typeof buildSignedTrustScoreView>[0], Facts | "missing" | "throws", string][] = [
  ["ALLOW", { origin: "https://shop.example.com" }, { recommendation: "ALLOW", attempts: 5, delivered: 4, settled: 5 }, 
    "ALLOW 38 0x72e885692cd4421c5326ede0108fbe44009d6fcb4f2767ca6423150b1929a44c8ace94f59fc8bfec700bcb6186c193a07248ab6160000ef6941e16b4f7748200"],
  ["WARN with payTo", { origin: "shop.example.com", payTo: PAY_TO }, { recommendation: "WARN", attempts: 2, delivered: 1, settled: 2 }, 
    "WARN 9 0x2ab3d635475132c53fd9a4553a5ecf13c03582e92d81224d88867bc0a199183cebbfdfbcd85d4092a17bc54d330cbc34f0effc3b344174da42c185ca3e923208"],
  ["BLOCK", { origin: "https://shop.example.com" }, { recommendation: "BLOCK", attempts: 3, delivered: 0, settled: 3 }, 
    "BLOCK 0 0xc8c42889f195be27e02a9fb4a7f69f84341f5d8a92679944ac5593be07385b94bde8d99820bfb2e475fa3e81b47ba9f0d9be1ac117acd564daf7d32ebb400b04"],
  ["no recommendation", { origin: "https://shop.example.com" }, { recommendation: null }, 
    "WARN null 0xaa87742f81534ed825ed85cbaf5021f439cea15e1ccecf36b0764b061e6d9f27d92f627a237c9ec2eb977edb6c0e39dbbf1c5802348956628a59429f90bb8700"],
  ["another word", { origin: "https://shop.example.com" }, { recommendation: "OTHER", attempts: 1, delivered: 1, settled: 1 }, 
    "UNKNOWN null 0x4f777b50819668a75b515ba209a398559a892d3da68f5067cf0e209234df102c58f87b692213a87c00564f22270db8e51ecc35f7c9628a8e891e4f4106258c0b"],
  ["not in the catalog", { origin: "https://shop.example.com", payTo: PAY_TO }, "missing", 
    "UNKNOWN null 0x03fc8bbfd88a25a2b0ba6898c5e187e6a14634cc61a604f1735a3f3efeeabb679f065f01014aa4bb8b0347f4623a74308733a8d2c32feec821241f8b968d4f05"],
  ["another chain", { origin: "https://shop.example.com", chain: " eip155:42220 " }, "missing", 
    "UNKNOWN null 0x2d8cc85f8aa15d5d913019b10c74b39c6131d47b3165b20d323b8fb5d1f275a96a975be28f2a4188ec045d42f7457ab0ff583d739663c7243e077354f1e0b10a"],
  ["read failed", { origin: "https://shop.example.com" }, "throws", "null"],
  ["not a URL", { origin: " " }, "missing", "null"],
];

test("the signed view is the same, byte by byte", async () => {
  const got: string[] = [];
  for (const [, query, facts] of CASES) {
    const view = await buildSignedTrustScoreView(query, deps(facts));
    got.push(view === null ? "null" : `${view.verdict} ${view.score} ${view.signature}`);
  }
  CASES.forEach(([name, , , want], i) => assert.equal(got[i], want, name));
});

test("the origin is read at its root with GET on the chain asked for", async () => {
  asked.length = 0;
  await buildSignedTrustScoreView({ origin: "https://shop.example.com", chain: "eip155:42220" }, deps("missing"));
  const [url, opts] = asked[0] as [string, { method?: string; network?: string }];
  assert.deepEqual([url, opts.method, opts.network], ["https://shop.example.com", "GET", "eip155:42220"]);
});

test("readOriginTrust gives the verdict of the signed view, and null when there is none to give", async () => {
  for (const [name, query, facts] of CASES) {
    const view = await buildSignedTrustScoreView(query, deps(facts));
    assert.equal((await readOriginTrust(query, deps(facts)))?.verdict ?? null, view?.verdict ?? null, name);
  }
});
