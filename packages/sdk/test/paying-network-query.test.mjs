// 0.10.12: resolve と decision に、払う網の CAIP-2 を network で載せる。
// Solana が ALLOW・Base が BLOCK の組で、network を送る SDK は払い、network 無しの問いは Base の判定。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { pay, payChecked, payOrRefuse, safePay } from "../dist/index.js";
import { SOLANA_MAINNET } from "../dist/pay-or-refuse.js";
import { CHAIN_PROFILES } from "../dist/chain-profile.js";
import { decisionFreshness, defaultVerifiedTerms } from "./_pay-or-refuse-harness.mjs";
import { after as __tmpAfter } from "node:test";
import { rmSync as __tmpRm } from "node:fs";

const __tmpDirs = [];
const __tmp = (d) => {
  __tmpDirs.push(d);
  return d;
};
__tmpAfter(() => {
  for (const d of __tmpDirs) __tmpRm(d, { recursive: true, force: true });
});

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const RESOURCE_ID = "ab".repeat(32);
const API = "https://vet402.com/api/v1";

function recommendationFor(url) {
  const net = new URL(String(url)).searchParams.get("network");
  if (net === SOLANA_MAINNET) return "ALLOW";
  return "BLOCK";
}

test("payOrRefuse: Solana の network を送ると払い、network 無しの問いは Base の BLOCK", async () => {
  const payer = Keypair.fromSeed(new Uint8Array(32).fill(1));
  const payee = Keypair.fromSeed(new Uint8Array(32).fill(7)).publicKey.toBase58();
  const resource = "https://sol-seller.example/api/v1/price/sol";
  const rpcUrl = "https://rpc.solana.example/";
  const accept = {
    scheme: "exact",
    network: SOLANA_MAINNET,
    amount: "20000",
    asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    payTo: payee,
    extra: { feePayer: Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58() },
  };
  const seen = [];
  const fetch = async (url, init) => {
    const u = String(url);
    seen.push(u);
    const rec = recommendationFor(u);
    if (u.includes("/resolve?q=")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    }
    if (u.includes("/decision")) {
      const body = {
        recommendation: rec,
        reason_codes: [rec === "ALLOW" ? "l0_pass" : "l0_fail"],
        facts: { l1: { n_delivered: rec === "ALLOW" ? 1 : 0 } },
        evidence: [],
        degraded: false,
        ...decisionFreshness(),
        verified_terms: defaultVerifiedTerms(payee, "20000", accept.asset, SOLANA_MAINNET),
      };
      return { ok: true, status: 200, json: async () => body, headers: new Map() };
    }
    if (u === rpcUrl) {
      return { ok: true, status: 200, json: async () => ({ result: { value: { blockhash: Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey.toBase58() } } }), headers: new Map() };
    }
    if (u.startsWith(resource)) {
      if (!(init?.headers ?? {})["PAYMENT-SIGNATURE"]) {
        return { ok: false, status: 402, json: async () => ({}), headers: new Map([["payment-required", b64({ x402Version: 2, accepts: [accept] })]]) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        headers: new Map([["PAYMENT-RESPONSE", b64({ success: true, transaction: "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW", network: SOLANA_MAINNET })]]),
      };
    }
    throw new Error(`forbidden call: ${u}`);
  };

  const paid = await payOrRefuse({
    payee,
    resource,
    amountUsd: 0.02,
    fetch,
    svm: { account: { address: payer.publicKey.toBase58(), signTransaction: async (tx) => { tx.sign([payer]); return tx; } }, rpcUrl },
  });
  assert.equal(paid.status, "paid", paid.decision?.reason_codes?.join(","));
  assert.equal(paid.signed, true);
  const decisionUrl = seen.find((u) => u.includes("/decision"));
  const resolveUrl = seen.find((u) => u.includes("/resolve?q="));
  assert.equal(new URL(decisionUrl).searchParams.get("network"), SOLANA_MAINNET);
  assert.equal(new URL(resolveUrl).searchParams.get("network"), SOLANA_MAINNET);

  const oldDecision = `${API}/resources/${RESOURCE_ID}/decision?role=payer`;
  assert.equal(recommendationFor(oldDecision), "BLOCK");
  assert.equal(new URL(oldDecision).searchParams.get("network"), null);
});

test("payOrRefuse: recommendation null は払わない", async () => {
  const payee = "0x36038e1d712c5e39f35952164ec58ec2b96caee7";
  const resource = "https://seller.example/v1/search";
  let signed = 0;
  const account = {
    address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    signTypedData: async () => {
      signed += 1;
      return "0xsig";
    },
  };
  const fetch = async (url) => {
    const u = String(url);
    if (u.includes("/resolve?q=")) {
      return { ok: true, status: 200, json: async () => ({ resource: { resource_id: RESOURCE_ID } }), headers: new Map() };
    }
    if (u.includes("/decision")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          recommendation: null,
          reason_codes: [],
          degraded: false,
          evidence: [],
          ...decisionFreshness(),
        }),
        headers: new Map(),
      };
    }
    throw new Error(`should not pay: ${u}`);
  };
  const r = await payOrRefuse({ payee, resource, amountUsd: 0.02, account, fetch, network: "base" });
  assert.equal(r.status, "refused");
  assert.equal(r.signed, false);
  assert.equal(signed, 0);
  assert.ok(r.decision.reason_codes.includes("payee_recommendation_not_allow"));
});

test("pay は Base の CAIP-2 を network に載せる", async () => {
  const resource = "https://seller.example/v1/search";
  const payTo = "0x36038e1d712c5e39f35952164ec58ec2b96caee7";
  const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const seen = [];
  const fetch = async (url) => {
    const u = String(url);
    seen.push(u);
    if (u.startsWith(resource)) {
      return new Response("{}", {
        status: 402,
        headers: {
          "payment-required": b64({
            x402Version: 2,
            resource: { url: resource },
            accepts: [{ scheme: "exact", network: "eip155:8453", asset: usdc, amount: "10000", payTo, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }],
          }),
        },
      });
    }
    if (u.includes("/resolve")) return new Response(JSON.stringify({ resource: { resource_id: RESOURCE_ID } }), { status: 200 });
    if (u.includes("/decision")) {
      return new Response(JSON.stringify({
        recommendation: "BLOCK",
        reason_codes: ["l0_fail"],
        degraded: false,
        evidence: [],
        facts: { l1: { n_delivered: 0 } },
        ...decisionFreshness(),
      }), { status: 200 });
    }
    throw new Error(u);
  };
  const account = { address: "0xDB62BD202914609830fA656F87996b91be3Aa673", signTypedData: async () => "0xsig" };
  const r = await pay(resource, undefined, { account, fetch });
  assert.equal(r.status, "refused");
  const decisionUrl = seen.find((u) => u.includes("/decision"));
  assert.equal(new URL(decisionUrl).searchParams.get("network"), CHAIN_PROFILES.base.network);
});

test("safePay の 402 が無い読みも Base の CAIP-2 を載せる", async () => {
  const resource = "https://seller.example/v1/down";
  const seen = [];
  const fetch = async (url) => {
    const u = String(url);
    seen.push(u);
    if (u.startsWith(resource)) return new Response("down", { status: 503 });
    if (u.includes("/resolve")) return new Response(JSON.stringify({ resource: { resource_id: RESOURCE_ID } }), { status: 200 });
    if (u.includes("/decision")) {
      return new Response(JSON.stringify({
        recommendation: "BLOCK",
        reason_codes: ["l0_fail"],
        degraded: false,
        evidence: [],
        facts: { l1: { n_delivered: 0 } },
        ...decisionFreshness(),
        alternatives: [],
      }), { status: 200 });
    }
    throw new Error(u);
  };
  const account = { address: "0xDB62BD202914609830fA656F87996b91be3Aa673", signTypedData: async () => "0xsig" };
  const r = await safePay(resource, undefined, { account, fetch });
  assert.equal(r.status, "refused");
  const nets = seen.filter((u) => u.includes("vet402.com") && (u.includes("/resolve") || u.includes("/decision"))).map((u) => new URL(u).searchParams.get("network"));
  assert.ok(nets.length >= 2);
  assert.ok(nets.every((n) => n === CHAIN_PROFILES.base.network));
});

test("payChecked は払う網を resolve と decision に載せる", async () => {
  const dir = __tmp(mkdtempSync(join(tmpdir(), "pay-checked-net-")));
  const resource = "https://seller.example/v1/search";
  const seen = [];
  const fetch = async (url) => {
    const u = String(url);
    seen.push(u);
    if (u.includes("/resolve")) return new Response(JSON.stringify({ resource: { resource_id: RESOURCE_ID } }), { status: 200 });
    if (u.includes("/decision")) {
      return new Response(JSON.stringify({ recommendation: "BLOCK", reason_codes: ["l0_fail"], degraded: false }), { status: 200 });
    }
    throw new Error(u);
  };
  const account = { address: "0xDB62BD202914609830fA656F87996b91be3Aa673", signTypedData: async () => "0xsig" };
  await payChecked({
    url: resource,
    amountUsd: 0.02,
    rules: { requireAllow: true },
    account,
    fetch,
    store: join(dir, "d.jsonl"),
    baseUrl: API,
  });
  const nets = seen.map((u) => new URL(u).searchParams.get("network"));
  assert.deepEqual(nets, [CHAIN_PROFILES.base.network, CHAIN_PROFILES.base.network]);

  seen.length = 0;
  const payer = Keypair.fromSeed(new Uint8Array(32).fill(4));
  await payChecked({
    url: resource,
    amountUsd: 0.02,
    rules: { requireAllow: true },
    svm: { account: { address: payer.publicKey.toBase58(), signTransaction: async (tx) => tx }, rpcUrl: "https://rpc.solana.example/" },
    fetch,
    store: join(dir, "s.jsonl"),
    baseUrl: API,
  });
  const solNets = seen.map((u) => new URL(u).searchParams.get("network"));
  assert.deepEqual(solNets, [SOLANA_MAINNET, SOLANA_MAINNET]);
});
