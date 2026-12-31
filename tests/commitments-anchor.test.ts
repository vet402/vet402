// /commitments の指紋（正規化 JSON の sha256）と、日次の Base の錨定への刻み（2026-12-07）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stringToHex, type Address, type Hex } from "viem";
import {
  COMMITMENT_DOCUMENTS,
  COMMITMENTS_CANON,
  COMMITMENTS_HISTORY,
  commitmentsCanonicalJson,
  commitmentsHash,
  currentCommitmentsEntry,
} from "@/lib/commitments/commitments-canon";
import { findFirstCommitmentsAnchor, addUtcDays, CommitmentsAnchorUnreadable } from "@/lib/commitments/commitments-anchors";
import { commitmentsVerifySteps, COMMITMENTS_CHANGE_RULE, COMMITMENTS_FINGERPRINT_INTRO } from "@/lib/commitments/commitments-copy";
import {
  anchorCalldataMessage,
  buildAnchorCalldata,
  parseAnchorCalldata,
  parseAnchorCommitmentsHash,
  verifyAnchorBaseTx,
  type AnchorBaseRpc,
} from "@/lib/observatory/anchor-base";
import { anchorMessage as scriptAnchorMessage, readCommitmentsHash } from "../scripts/anchor-base.mjs";

const SIGNER = "0x1111111111111111111111111111111111111111" as Address;
const ROOT = createHash("sha256").update("root").digest("hex");
const DAY = "2026-12-07";

function reverseKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reverseKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).reverse().map(([k, x]) => [k, reverseKeys(x)]));
  }
  return v;
}

test("fingerprint is the sha256 of the JCS bytes and does not depend on key order", () => {
  const json = commitmentsCanonicalJson();
  assert.equal(commitmentsHash(), createHash("sha256").update(json, "utf8").digest("hex"));
  assert.match(commitmentsHash(), /^[0-9a-f]{64}$/);
  assert.equal(commitmentsHash(), commitmentsHash());
  assert.equal(commitmentsCanonicalJson(reverseKeys(COMMITMENTS_CANON)), json);
  assert.equal(commitmentsHash(reverseKeys(COMMITMENTS_CANON)), commitmentsHash());
  // JCS: sorted keys, no whitespace.
  assert.ok(json.startsWith('{"aggregatorTier":{'), json.slice(0, 40));
  assert.doesNotMatch(json, /\n|": /);
});

test("a change to the commitments changes the fingerprint", () => {
  const edited = { ...COMMITMENTS_CANON, aggregatorTier: { ...COMMITMENTS_CANON.aggregatorTier, freeCheckTargetIntervalMinutes: 31 } };
  assert.notEqual(commitmentsHash(edited), commitmentsHash());
});

test("history ends with the current fingerprint and keeps every past entry well formed", () => {
  assert.ok(COMMITMENTS_HISTORY.length >= 1);
  assert.equal(
    currentCommitmentsEntry().hash,
    commitmentsHash(),
    "COMMITMENTS_CANON changed: append { hash, publishedOn } to COMMITMENTS_HISTORY and keep the old rows",
  );
  const seen = new Set<string>();
  let prevDay = "";
  for (const e of COMMITMENTS_HISTORY) {
    assert.match(e.hash, /^[0-9a-f]{64}$/);
    assert.match(e.publishedOn, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(!seen.has(e.hash), `duplicate fingerprint ${e.hash}`);
    assert.ok(e.publishedOn >= prevDay, "history is oldest first");
    seen.add(e.hash);
    prevDay = e.publishedOn;
  }
  assert.equal(COMMITMENTS_HISTORY[0]!.hash, "e26a01eaf613ecde21c65bfb8af95a114f861e0ee44f412a1ae8a1bc7286d943");
});

test("anchor calldata carries the fingerprint and old calldata still parses", () => {
  const h = commitmentsHash();
  const msg = anchorCalldataMessage(DAY, ROOT, h);
  assert.equal(msg, `vet402-anchor:v1:${DAY}:${ROOT}:commitments:${h}`);
  const input = buildAnchorCalldata(DAY, ROOT, h);
  assert.deepEqual(parseAnchorCalldata(input), { day: DAY, rootHash: ROOT });
  assert.equal(parseAnchorCommitmentsHash(input), h);
  const old = buildAnchorCalldata(DAY, ROOT);
  assert.deepEqual(parseAnchorCalldata(old), { day: DAY, rootHash: ROOT });
  assert.equal(parseAnchorCommitmentsHash(old), null);
  assert.equal(parseAnchorCommitmentsHash(stringToHex(`${msg}x`)), null);
  assert.throws(() => anchorCalldataMessage(DAY, ROOT, "abc"), /invalid_commitments_hash/);
});

test("the anchor script builds the same message as the server parser", async () => {
  const h = commitmentsHash();
  assert.equal(scriptAnchorMessage(DAY, ROOT, h), anchorCalldataMessage(DAY, ROOT, h));
  assert.equal(scriptAnchorMessage(DAY, ROOT), anchorCalldataMessage(DAY, ROOT));
  const ok = async () => new Response(JSON.stringify({ hash: h.toUpperCase() }), { status: 200 });
  assert.equal(await readCommitmentsHash("https://x.test", ok), h);
  const bad = async () => new Response(JSON.stringify({ hash: "nope" }), { status: 200 });
  assert.equal(await readCommitmentsHash("https://x.test", bad), null);
  const down = async () => new Response("", { status: 503 });
  assert.equal(await readCommitmentsHash("https://x.test", down), null);
});

function rpcWith(txs: Record<string, { from: Address; to: Address; input: Hex }>): AnchorBaseRpc {
  return {
    async getTransactionReceipt(h) {
      return txs[h.toLowerCase()] ? { status: "success" } : null;
    },
    async getTransaction(h) {
      const t = txs[h.toLowerCase()];
      return t ? { ...t, value: 0n } : null;
    },
  };
}

test("first anchor is the earliest verified tx that carries the fingerprint", async () => {
  const h = commitmentsHash();
  const txOld = `0x${"01".repeat(32)}`;
  const txNew = `0x${"02".repeat(32)}`;
  const txLater = `0x${"03".repeat(32)}`;
  const rootB = createHash("sha256").update("b").digest("hex");
  const rootC = createHash("sha256").update("c").digest("hex");
  const rpc = rpcWith({
    [txOld]: { from: SIGNER, to: SIGNER, input: buildAnchorCalldata("2026-12-05", ROOT) },
    [txNew]: { from: SIGNER, to: SIGNER, input: buildAnchorCalldata("2026-12-06", rootB, h) },
    [txLater]: { from: SIGNER, to: SIGNER, input: buildAnchorCalldata("2026-12-07", rootC, h) },
  });
  const rows = [
    { day: "2026-12-05", rootHash: ROOT, anchoredTx: txOld },
    { day: "2026-12-06", rootHash: rootB, anchoredTx: txNew },
    { day: "2026-12-07", rootHash: rootC, anchoredTx: txLater },
  ];
  const found = await findFirstCommitmentsAnchor(h, rows, rpc, () => SIGNER);
  assert.deepEqual(found, { chainId: 8453, day: "2026-12-06", txHash: txNew, txUrl: `https://basescan.org/tx/${txNew}` });
  assert.equal(await findFirstCommitmentsAnchor("f".repeat(64), rows, rpc, () => SIGNER), null);
  // 別の財布が送った取引は拾わない。
  const other = "0x2222222222222222222222222222222222222222" as Address;
  assert.equal(await findFirstCommitmentsAnchor(h, rows, rpc, () => other), null);
  assert.equal((await verifyAnchorBaseTx(txNew as Hex, "2026-12-06", rootB, SIGNER, rpc)).ok, true);
  assert.equal(addUtcDays("2026-12-01", -2), "2026-11-29");
});

test("an RPC that cannot read the anchor tx throws instead of returning not anchored", async () => {
  const h = commitmentsHash();
  const tx = `0x${"04".repeat(32)}`;
  const rootB = createHash("sha256").update("b").digest("hex");
  const rows = [{ day: "2026-12-06", rootHash: rootB, anchoredTx: tx }];
  const down: AnchorBaseRpc = {
    async getTransactionReceipt() {
      return null;
    },
    async getTransaction() {
      return null;
    },
  };
  await assert.rejects(findFirstCommitmentsAnchor(h, rows, down, () => SIGNER), CommitmentsAnchorUnreadable);
  // 取引は読めるが receipt が読めない（RPC が片方だけ落ちた）ときも投げる。
  const half: AnchorBaseRpc = {
    async getTransactionReceipt() {
      return null;
    },
    async getTransaction() {
      return { from: SIGNER, to: SIGNER, input: buildAnchorCalldata("2026-12-06", rootB, h), value: 0n };
    },
  };
  await assert.rejects(findFirstCommitmentsAnchor(h, rows, half, () => SIGNER), CommitmentsAnchorUnreadable);
});

const BANNED = /\b(we|our|us)\b|—|–|;|, not the\b/i;

test("verify steps show the fingerprint, the hash command and the tx command", () => {
  const h = commitmentsHash();
  const pending = commitmentsVerifySteps(h, null);
  assert.match(pending[0]!.command!, /^curl -sL 'https:\/\/vet402\.com\/api\/v1\/commitments\?format=canonical' \| shasum -a 256$/);
  assert.ok(pending[1]!.text.includes(h));
  assert.match(pending[2]!.text, /vet402-anchor:v1:<day>:<ledger root>:commitments:<fingerprint>/);
  const tx = `0x${"ab".repeat(32)}`;
  const done = commitmentsVerifySteps(h, tx);
  assert.equal(done[2]!.command, `cast tx ${tx} input --rpc-url https://mainnet.base.org | cast to-ascii`);
  for (const s of [...pending, ...done]) assert.doesNotMatch(s.text, BANNED, s.text);
  assert.doesNotMatch(COMMITMENTS_FINGERPRINT_INTRO, BANNED);
  assert.doesNotMatch(COMMITMENTS_CHANGE_RULE, BANNED);
});

test("the /commitments page renders the fingerprint, the first anchor and the steps", () => {
  const page = readFileSync("src/app/commitments/page.tsx", "utf8");
  assert.match(page, /const hash = commitmentsHash\(\)/);
  assert.match(page, /data-testid="commitments-hash"/);
  assert.match(page, /commitmentsVerifySteps\(hash, firstAnchor\?\.txHash \?\? null\)/);
  assert.match(page, /Check it yourself/);
  for (const doc of COMMITMENT_DOCUMENTS) {
    assert.ok(page.includes(`href: "${doc.path}"`), `page lists ${doc.path}`);
    assert.ok(page.includes(`title: "${doc.title}"`), `page title ${doc.title}`);
    assert.ok(page.includes(`"${doc.summary}"`), `page summary for ${doc.path}`);
    assert.ok(page.includes(`published: "${doc.published}"`), `page date for ${doc.path}`);
  }
  assert.equal((page.match(/href: "\/commitments\//g) ?? []).length, COMMITMENT_DOCUMENTS.length);
  const prose = page
    .replace(/\{[^{}]*\}/g, " ")
    .match(/>([^<>]+)</g)!
    .map((m) => m.slice(1, -1).trim())
    .filter((t) => /[a-z]{3}/i.test(t) && !/[=(]/.test(t));
  for (const t of prose) assert.doesNotMatch(t, BANNED, t);
  const route = readFileSync("src/app/api/v1/commitments/route.ts", "utf8");
  assert.match(route, /format"\) === "canonical"/);
  assert.match(route, /verify: commitmentsVerifySteps/);
});

test("the aggregator tier page renders its rules from the canon", () => {
  const page = readFileSync("src/app/commitments/aggregator-tier/page.tsx", "utf8");
  assert.match(page, /AGG_TIER_SETTINGS_CANON\.map/);
  assert.match(page, /AGG_TIER_SELECTION_CANON\.map/);
  assert.match(page, /freeCheckTargetIntervalMinutes/);
});

test("財布を替えた後も、前の財布が刻んだ指紋と今の財布が刻んだ指紋の両方を見つける（日で財布が決まる）", async () => {
  const h = commitmentsHash();
  const OLD = "0xd9dEe7E9382a73b365845CC8A989DF26b2386354" as Address;
  const NOW = "0xDCa32C99BD3706eDf7952a1A47385d9C008CDce9" as Address;
  const tx = `0x${"0a".repeat(32)}`;
  const at = (day: string, from: Address) =>
    findFirstCommitmentsAnchor(h, [{ day, rootHash: ROOT, anchoredTx: tx }], rpcWith({ [tx]: { from, to: from, input: buildAnchorCalldata(day, ROOT, h) } }));
  assert.equal((await at("2026-12-29", OLD))?.txHash, tx);
  assert.equal((await at("2026-12-30", NOW))?.txHash, tx);
  assert.equal(await at("2026-12-29", NOW), null);
  assert.equal(await at("2026-12-30", OLD), null);
});
