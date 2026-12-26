// 2026-12-23 監査 中2・中3: 公開しているコードを、書いてあるとおりに動かして、サーバーが受ける署名まで作れることを確かめる。
// @x402/core と @x402/evm は本物（devDependencies）。@x402/fetch はこのリポに無いので、402 を読む・署名する・送り直すの
// 3 手だけをここで書く（設定の読み方と署名は core と evm）。鍵は使い捨てで、残高は無い。外には出ない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as viem from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import {
  PERMIT2,
  USDG,
  checkSignature as checkUsdg,
  parsePaymentHeader as readUsdg,
  paymentRequired as usdgRequired,
} from "../packages/rwa/x402";
import { sellerPlanClientCapNote, sellerPlanClientCapSetting, sellerPlanClientCapSnippet } from "@/lib/billing/seller-plan-copy";
import { SELLER_PLAN_TIERS } from "@/lib/billing/seller-plan-tiers";
import { proUsdcClientCapSnippet } from "@/lib/billing/pro-usdc-copy";
import { PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { rwaUsdgLaneClosedNote } from "@/lib/rwa-usdg-lane";
import { rwaUsdgApproveSnippet, rwaUsdgClientNote, rwaUsdgClientSnippet } from "@/lib/rwa-paid-copy";
import { b64json, checkSignature, parsePaymentShape, paymentRequirements } from "@/lib/x402/base-usdc";
import { PRO_KEYLESS_RECOVERY_PURPOSE, proKeylessRecoveryMessage } from "@/lib/billing/pro-keyless-plan";
import { freshAccount } from "./helpers/receive-payment-signers";

const req = createRequire(import.meta.url);
type Config = { schemes: unknown[]; spendControls?: unknown };
const { x402Client } = req("@x402/core/client") as {
  x402Client: { fromConfig(c: Config): { createPaymentPayload(r: unknown): Promise<unknown> } };
};
const http = req("@x402/core/http") as {
  decodePaymentRequiredHeader(h: string): unknown;
  encodePaymentSignatureHeader(p: unknown): string;
};
const { ExactEvmScheme } = req("@x402/evm/exact/client") as { ExactEvmScheme: unknown };

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
function wrapFetchWithPaymentFromConfig(inner: Fetch, config: Config): Fetch {
  const client = x402Client.fromConfig(config);
  return async (url, init = {}) => {
    const first = await inner(url, init);
    if (first.status !== 402) return first;
    const payload = await client.createPaymentPayload(http.decodePaymentRequiredHeader(first.headers.get("PAYMENT-REQUIRED")!));
    return inner(url, { ...init, headers: { "PAYMENT-SIGNATURE": http.encodePaymentSignatureHeader(payload) } });
  };
}

/** import の行だけを外し、残りを一字も変えずに動かす。 */
async function runSnippet(code: string, scope: Record<string, unknown>, returns: string): Promise<unknown> {
  const body = code.split("\n").filter((l) => !l.startsWith("import ")).join("\n");
  const AsyncFunction = (async () => {}).constructor as new (...a: string[]) => (...v: unknown[]) => Promise<unknown>;
  return new AsyncFunction(...Object.keys(scope), `${body}\nreturn ${returns};`)(...Object.values(scope));
}

/** 402 を返し、署名が届いたらサーバーと同じ検査に通す。 */
function localWall(terms: { header: string; accept(signature: string): Promise<boolean> }) {
  const seen: { url: string; method: string; accepted?: boolean }[] = [];
  const fetchStub: Fetch = async (url, init = {}) => {
    const sent = new Headers(init.headers).get("PAYMENT-SIGNATURE");
    const call = { url, method: init.method ?? "GET" };
    if (!sent) {
      seen.push(call);
      return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": terms.header } });
    }
    seen.push({ ...call, accepted: await terms.accept(sent) });
    return new Response("{}", { status: 200 });
  };
  return { seen, fetchStub };
}

function baseWall(amount: string) {
  const accepts = paymentRequirements({ amount, maxTimeoutSeconds: 900 });
  return localWall({
    header: b64json({ x402Version: 2, resource: { url: "https://vet402.com/x" }, accepts: [accepts] }),
    // サーバーと同じ検査: 形・額・宛先と、from の鍵の署名。
    accept: (s) => checkSignature(parsePaymentShape(s, accepts)),
  });
}

async function runClient(code: string, wall: ReturnType<typeof baseWall>, account: PrivateKeyAccount, returns = "res") {
  return runSnippet(code, { fetch: wall.fetchStub, account, ExactEvmScheme, wrapFetchWithPaymentFromConfig }, returns);
}

test("the seller plan code signs the price of every tier once the cap is that price, and the first tier as printed", async () => {
  for (const tier of SELLER_PLAN_TIERS) {
    const dollars = `$${BigInt(tier.amountAtomic) / 1_000_000n}`;
    const wall = baseWall(tier.amountAtomic);
    const code = sellerPlanClientCapSnippet().replace(sellerPlanClientCapSetting(), sellerPlanClientCapSetting(dollars));
    const res = (await runClient(code, wall, freshAccount())) as Response;
    assert.equal(res.status, 200);
    assert.equal(wall.seen[1]!.method, "POST");
    assert.equal(wall.seen[1]!.accepted, true);
  }
  // 設定が無ければ、公式クライアントは署名の前に断る（この案内が要る理由）。
  const plain = sellerPlanClientCapSnippet().replace(`  ${sellerPlanClientCapSetting()},\n`, "");
  await assert.rejects(runClient(plain, baseWall("29000000"), freshAccount()), /maxAmountPerPayment \(\$1/);
});

test("the Pro code signs 49 USDC", async () => {
  const wall = baseWall(PRO_USDC_PRICE_ATOMIC);
  const pay = (await runClient(proUsdcClientCapSnippet(), wall, freshAccount(), "fetchWithPayment")) as Fetch;
  assert.equal((await pay("https://vet402.com/api/v1/billing/pro/keyless", { method: "POST" })).status, 200);
  assert.equal(wall.seen[1]!.accepted, true);
});

test("the USDG code signs a Permit2 payment this server accepts, and needs the allowedAssets entry", async () => {
  const saved = process.env.RWA_USDG_LANE;
  process.env.RWA_USDG_LANE = "open";
  try {
    const wall = () =>
      localWall({ header: b64json(usdgRequired("https://vet402.com/api/v1/rwa/paid/facts/0x0")), accept: (s) => checkUsdg(readUsdg(s)) });
    const w = wall();
    const res = (await runClient(rwaUsdgClientSnippet(), w, freshAccount())) as Response;
    assert.equal(res.status, 200);
    assert.equal(w.seen[1]!.accepted, true);
    const plain = rwaUsdgClientSnippet().replace(/ {2}spendControls: \{[\s\S]*?\n {2}\},\n/, "");
    assert.doesNotMatch(plain, /spendControls/);
    await assert.rejects(runClient(plain, wall(), freshAccount()), /allowedAssets/);
  } finally {
    if (saved === undefined) delete process.env.RWA_USDG_LANE;
    else process.env.RWA_USDG_LANE = saved;
  }
});

test("the approve code sends one approve of 1 USDG to Permit2 on chain 4663", async () => {
  const raw: viem.Hex[] = [];
  const answers: Record<string, unknown> = {
    eth_chainId: "0x1237",
    eth_getTransactionCount: "0x0",
    eth_estimateGas: "0xc350",
    eth_maxPriorityFeePerGas: "0x1",
    eth_gasPrice: "0x2",
    eth_getBlockByNumber: { number: "0x1", baseFeePerGas: "0x1", timestamp: "0x1", transactions: [] },
  };
  const transport = () =>
    viem.custom({
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        if (method === "eth_sendRawTransaction") {
          raw.push(params![0] as viem.Hex);
          return `0x${"ab".repeat(32)}`;
        }
        if (!(method in answers)) throw new Error(`no answer for ${method}`);
        return answers[method];
      },
    });
  await runSnippet(
    rwaUsdgApproveSnippet(),
    { account: freshAccount(), createWalletClient: viem.createWalletClient, erc20Abi: viem.erc20Abi, http: transport },
    "hash",
  );
  assert.equal(raw.length, 1);
  const tx = viem.parseTransaction(raw[0]!);
  assert.equal(tx.chainId, 4663);
  assert.equal(tx.to?.toLowerCase(), USDG.toLowerCase());
  const call = viem.decodeFunctionData({ abi: viem.erc20Abi, data: tx.data! });
  assert.equal(call.functionName, "approve");
  assert.deepEqual(call.args, [PERMIT2, 1_000_000n]);
});

test("the recovery message printed in the OpenAPI file is the message the server checks", () => {
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const message = proKeylessRecoveryMessage({ payer: "<payer, lowercase>", issuedAt: "<issued_at>", nonce: "<nonce, lowercase>" });
  assert.ok(message.includes(PRO_KEYLESS_RECOVERY_PURPOSE));
  assert.ok(yaml.includes(message.split("\n").map((l) => `        ${l}`).join("\n")));
});

test("the API docs and the OpenAPI file carry the same notes and the same code", () => {
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const section = (path: string) => {
    const start = yaml.indexOf(`\n  ${path}:\n`);
    assert.ok(start > 0, path);
    return yaml.slice(start, yaml.indexOf("\n  /api/", start + 5));
  };
  const cases: [string, string, string[]][] = [["/api/v1/billing/seller-plan", sellerPlanClientCapNote(), [sellerPlanClientCapSnippet()]]];
  for (const [path, note, snippets] of cases) {
    assert.ok(section(path).replace(/\s+/g, " ").includes(note), `${path}: note`);
    for (const code of snippets) {
      const indented = code.split("\n").map((l) => (l ? `        ${l}` : l)).join("\n");
      assert.ok(section(path).includes(indented), `${path}: code`);
    }
    const card = apiDocEndpoints().find((e) => e.path === path.replace("{address}", ":address"));
    for (const code of snippets) assert.ok(card?.request?.includes(code), `${path}: /docs/api code`);
    assert.ok(String(card?.note).includes(note), `${path}: /docs/api card`);
  }
  const usdgPath = "/api/v1/rwa/paid/facts/{address}";
  const closedNote = rwaUsdgLaneClosedNote();
  assert.ok(section(usdgPath).replace(/\s+/g, " ").includes("payment_lane_closed"), `${usdgPath}: openapi closed`);
  assert.doesNotMatch(section(usdgPath), /wrapFetchWithPaymentFromConfig/);
  const usdgCard = apiDocEndpoints().find((e) => e.path === "/api/v1/rwa/paid/facts/:address");
  assert.ok(String(usdgCard?.note).includes(closedNote), `${usdgPath}: /docs/api closed note`);
  assert.equal(usdgCard?.request, undefined);
});
