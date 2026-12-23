import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { BASE_ADD_CHAIN_PARAMS, ethEnsureChain, ethSwitchChain, type EthProvider } from "../src/lib/wallet/eip1193";

/** A fake EIP-1193 wallet. `known` lists chain ids it can switch to. `refuse` makes it reject the switch like a user would. */
function wallet(start: number, known: number[], opts: { refuse?: boolean; refuseAdd?: boolean } = {}) {
  let chain = start;
  const calls: string[] = [];
  const eth: EthProvider = {
    async request({ method, params }) {
      calls.push(method);
      if (method === "eth_chainId") return `0x${chain.toString(16)}`;
      if (method === "wallet_switchEthereumChain") {
        if (opts.refuse) throw Object.assign(new Error("User rejected"), { code: 4001 });
        const want = parseInt((params?.[0] as { chainId: string }).chainId, 16);
        if (!known.includes(want)) throw Object.assign(new Error("Unrecognized chain"), { code: 4902 });
        chain = want;
        return null;
      }
      if (method === "wallet_addEthereumChain") {
        if (opts.refuseAdd) throw Object.assign(new Error("User rejected"), { code: 4001 });
        const want = parseInt((params?.[0] as { chainId: string }).chainId, 16);
        known.push(want);
        chain = want; // MetaMask switches to a chain it has just added
        return null;
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return { eth, calls };
}

test("a wallet on another chain is asked to switch, and ends on Base", async () => {
  const w = wallet(685689, [685689, 8453]);
  assert.equal(await ethSwitchChain(w.eth, 8453), 8453);
  assert.ok(w.calls.includes("wallet_switchEthereumChain"));
  assert.ok(!w.calls.includes("wallet_addEthereumChain"));
});

test("a wallet already on Base is not asked anything", async () => {
  const w = wallet(8453, [8453]);
  assert.equal(await ethSwitchChain(w.eth, 8453), 8453);
  assert.deepEqual(w.calls, ["eth_chainId"]);
});

test("a wallet that does not know Base gets Base added, then is on Base", async () => {
  const w = wallet(1, [1]);
  assert.equal(await ethSwitchChain(w.eth, 8453), 8453);
  assert.ok(w.calls.includes("wallet_addEthereumChain"));
});

test("a refused switch leaves the wallet where it was, so the Base check still stops the payment", async () => {
  const w = wallet(685689, [685689, 8453], { refuse: true });
  assert.equal(await ethSwitchChain(w.eth, 8453), 685689);
  const r = wallet(1, [1], { refuseAdd: true });
  assert.equal(await ethSwitchChain(r.eth, 8453), 1);
});

test("the Base params name chain 0x2105 and its public RPC and explorer", () => {
  assert.equal(parseInt(BASE_ADD_CHAIN_PARAMS.chainId, 16), 8453);
  assert.deepEqual(BASE_ADD_CHAIN_PARAMS.rpcUrls, ["https://mainnet.base.org"]);
});

test("the seller plan pay button asks for the switch before the Base check", () => {
  const src = readFileSync("src/components/sellers/SellerPlanBrowserPay.tsx", "utf8");
  const sw = src.indexOf("await ethSwitchChain(eth, BASE_CHAIN_ID)");
  const gate = src.indexOf("baseChainGateMessage(chainId)");
  assert.ok(sw > 0 && gate > sw, "switch must come before the gate");
});

test("ethEnsureChain says why the wallet did not move, and never reports ok while the wallet is elsewhere", async () => {
  assert.deepEqual(await ethEnsureChain(wallet(1, [1, 8453]).eth, 8453), { ok: true, chainId: 8453 });
  assert.deepEqual(await ethEnsureChain(wallet(1, [1, 8453], { refuse: true }).eth, 8453), { ok: false, reason: "refused", chainId: 1 });
  assert.deepEqual(await ethEnsureChain(wallet(1, [1], { refuseAdd: true }).eth, 8453), { ok: false, reason: "refused", chainId: 1 });
  // Answers the switch with success and stays put.
  const liar: EthProvider = { request: async ({ method }) => (method === "eth_chainId" ? "0x1" : null) };
  assert.deepEqual(await ethEnsureChain(liar, 8453), { ok: false, reason: "failed", chainId: 1 });
});

test("a wallet that adds Base without moving to it (EIP-3085 allows this) is then switched", async () => {
  let chain = 1;
  let added = false;
  const eth: EthProvider = {
    async request({ method }) {
      if (method === "eth_chainId") return `0x${chain.toString(16)}`;
      if (method === "wallet_addEthereumChain") {
        added = true;
        return null;
      }
      if (!added) throw Object.assign(new Error("Unrecognized chain"), { code: 4902 });
      chain = 8453;
      return null;
    },
  };
  assert.deepEqual(await ethEnsureChain(eth, 8453), { ok: true, chainId: 8453 });
});
