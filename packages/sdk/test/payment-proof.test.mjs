// Revocable payment proof. Keys are made inside the test only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPaymentProof, createRevocationList } from "../dist/payment-proof/create.js";
import { verifyPaymentProof } from "../dist/payment-proof/verify.js";

const ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAYEE = `0x${"Bb".repeat(20)}`;
const TX = `0x${"cC".repeat(32)}`;
const T0 = 1_797_724_800;
const LIST = "https://payer.example/revoked.json";
const payer = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const FIELDS = { amount: { value: "1000000" }, asset: { value: ASSET }, network: { value: "eip155:8453" }, pay_to: { value: PAYEE }, resource: { value: "https://seller.example/report?id=7" }, tx_hash: { value: TX }, tx_time: { value: String(T0) } };
const input = (fields = {}, over = {}) => ({ audience: "auditor", not_before: T0, not_after: T0 + 900, revocation_locator: null, fields: { ...FIELDS, ...fields }, ...over });
const hide = (...names) => Object.fromEntries(names.map((n) => [n, { ...FIELDS[n], hide: true }]));
async function make(fields, over, by = payer) {
  const made = createPaymentProof(input(fields, over));
  assert.ok(made.ok);
  return { ...made, proof: { ...made.unsigned, signature: await by.signTypedData(made.typed_data) } };
}
const row = (over = {}) => ({ asset: ASSET, from: payer.address, to: PAYEE, amount: "1000000", ...over });
const chain = (over = {}) => ({ network: "eip155:8453", hash: TX, success: true, time: T0, transfers: [row()], ...over });
const options = (over = {}) => ({ now: T0, audience: "auditor", chain: chain(), revocation_list: null, known_epoch: null, ...over });
const reason = async (proof, over) => {
  const r = await verifyPaymentProof(proof, options(over));
  return r.ok ? "ok" : r.reason;
};
const without = (o, k) => Object.fromEntries(Object.entries(o).filter(([name]) => name !== k));
const list = async (revoked, over = {}, by = payer) => {
  const made = createRevocationList({ network: "eip155:8453", locator: LIST, epoch: 5, issued_at: T0, expires_at: T0 + 3600, revoked, ...over });
  assert.ok(made.ok);
  return { ...made.unsigned, signature: await by.signTypedData(made.typed_data) };
};

test("P1 a signed proof verifies and says what is shown, hidden and not stated", async () => {
  const a = await make(hide("resource"));
  assert.deepEqual(await verifyPaymentProof(a.proof, options()), {
    ok: true, payer: payer.address.toLowerCase(),
    shown: { amount: "1000000", asset: ASSET.toLowerCase(), network: "eip155:8453", pay_to: PAYEE.toLowerCase(), tx_hash: TX.toLowerCase(), tx_time: String(T0) },
    hidden: ["resource"], not_stated: [], list_epoch: null,
  });
  const b = await make({ resource: undefined });
  assert.deepEqual((await verifyPaymentProof(b.proof, options())).not_stated, ["resource"]);
  assert.equal(await reason(JSON.parse(JSON.stringify(a.proof))), "ok");
});

test("P2 a hidden value and its salt are not in the proof, and two proofs of one value differ", async () => {
  const a = await make(hide("amount", "asset", "pay_to", "resource", "tx_time"));
  const b = await make(hide("amount"));
  const text = JSON.stringify([a.proof, a.typed_data], (_, v) => (typeof v === "bigint" ? String(v) : v)).toLowerCase();
  assert.deepEqual(Object.keys(a.kept), ["amount", "asset", "pay_to", "resource", "tx_time"]);
  for (const { salt } of Object.values(a.kept)) assert.ok(/^[0-9a-f]{64}$/.test(salt) && !text.includes(salt));
  for (const name of ["asset", "pay_to", "resource"]) assert.ok(!text.includes(a.kept[name].value), name);
  assert.deepEqual(Object.keys(a.proof.fields.amount), ["mode", "commitment"]);
  assert.notEqual(a.proof.fields.amount.commitment, b.proof.fields.amount.commitment);
  assert.notEqual(a.proof.proof_nonce, b.proof.proof_nonce);
});

test("P3 each shown field is compared with the chain, and a hidden one is not", async () => {
  const wrong = {
    amount: { transfers: [row({ amount: "999999" })] }, asset: { transfers: [row({ asset: PAYEE })] },
    pay_to: { transfers: [row({ to: other.address })] }, tx_time: { time: T0 + 1 },
  };
  for (const [name, facts] of Object.entries(wrong)) {
    assert.equal(await reason((await make()).proof, { chain: chain(facts) }), "chain_mismatch", name);
    const r = await verifyPaymentProof((await make(hide(name))).proof, options({ chain: chain(facts) }));
    assert.deepEqual([r.ok, r.hidden], [true, [name]], name);
  }
});

test("P4 the payer must be the sender of one movement that agrees with everything shown", async () => {
  const { proof } = await make();
  const all = await make(hide("amount", "asset", "pay_to", "resource", "tx_time"));
  const at = (p, facts) => reason(p, { chain: facts === null ? null : chain(facts) });
  assert.equal(await at(proof, { transfers: [row({ from: other.address })] }), "chain_mismatch");
  assert.equal(await at(all.proof, { transfers: [row({ from: other.address })] }), "chain_mismatch");
  assert.equal(await at(all.proof, { transfers: [] }), "chain_mismatch");
  // Two halves, or two rows that each agree in part, are not one payment.
  assert.equal(await at(proof, { transfers: [row({ amount: "500000" }), row({ amount: "500000" })] }), "chain_mismatch");
  assert.equal(await at(proof, { transfers: [row({ amount: "1" }), row({ to: other.address })] }), "chain_mismatch");
  assert.equal(await at(proof, { transfers: [row({ from: other.address }), row()] }), "ok");
  assert.equal(await at(proof, { hash: `0x${"dd".repeat(32)}` }), "chain_mismatch");
  assert.equal(await at(proof, { network: "eip155:42220" }), "chain_mismatch");
  assert.equal(await at(proof, { success: false }), "chain_not_settled");
  assert.equal(await at(proof, null), "chain_not_provided");
  for (const bad of [{ success: 1 }, { time: "1" }, { hash: null }, { network: 8453 }, { transfers: null }, { extra: 1 }]) assert.equal(await at(proof, bad), "chain_unreadable", JSON.stringify(bad));
  for (const t of [null, 1, {}, row({ amount: 1000000 }), row({ from: null }), row({ to: null })]) assert.equal(await at(proof, { transfers: [t] }), "chain_mismatch", JSON.stringify(t));
});

test("P5 every change to a signed proof is refused", async () => {
  const { proof } = await make(hide("resource"), { revocation_locator: LIST, not_after: T0 + 86_400 });
  const ok = { revocation_list: await list([]) };
  assert.equal(await reason(proof, ok), "ok");
  const changes = {
    proof_nonce: `0x${"01".repeat(32)}`, audience: "someone else", not_before: T0 - 1, not_after: T0 + 86_401, revocation_locator: "https://payer.example/other.json",
    signature: await other.signTypedData(createPaymentProof(input()).typed_data),
  };
  for (const [key, value] of Object.entries(changes)) assert.notEqual(await reason({ ...proof, [key]: value }, { ...ok, audience: key === "audience" ? value : "auditor" }), "ok", key);
  const field = (name, over) => ({ ...proof, fields: { ...proof.fields, [name]: { ...proof.fields[name], ...over } } });
  const lie = { amount: "2", asset: PAYEE.toLowerCase(), network: "eip155:1", pay_to: other.address.toLowerCase(), tx_hash: `0x${"ab".repeat(32)}`, tx_time: "5" };
  for (const [name, value] of Object.entries(lie)) {
    // The chain facts agree with the lie, so only the signature can find it.
    const facts = chain({ network: name === "network" ? value : "eip155:8453", hash: name === "tx_hash" ? value : TX, time: name === "tx_time" ? 5 : T0, transfers: [row({ ...(name === "amount" ? { amount: value } : {}), ...(name === "asset" ? { asset: value } : {}), ...(name === "pay_to" ? { to: value } : {}) })] });
    assert.notEqual(await reason(field(name, { value }), { ...ok, chain: facts }), "ok", name);
    assert.notEqual(await reason(field(name, { salt: "0".repeat(64) }), ok), "ok", `${name} salt`);
  }
  assert.notEqual(await reason(field("resource", { commitment: `0x${"0".repeat(64)}` }), ok), "ok");
  assert.notEqual(await reason({ ...proof, fields: without(proof.fields, "resource") }, ok), "ok");
});

test("P5b a hidden field cannot be turned into a shown one, or a shown one into a hidden one, without the payer", async () => {
  const a = await make(hide("amount"));
  const opened = { ...a.proof, fields: { ...a.proof.fields, amount: { mode: "shown", ...a.kept.amount } } };
  assert.notEqual(await reason(opened), "ok");
  const b = await make();
  const c = createPaymentProof(input(hide("amount")));
  assert.notEqual(await reason({ ...b.proof, fields: { ...b.proof.fields, amount: c.unsigned.fields.amount } }), "ok");
});

test("P6 a proof is for one reader, from its first second to the one before its last", async () => {
  const { proof } = await make();
  assert.equal(await reason(proof, { audience: "Auditor" }), "audience_mismatch");
  assert.equal(await reason(proof, { now: T0 - 1 }), "not_yet_valid");
  assert.equal(await reason(proof, { now: T0 + 899 }), "ok");
  assert.equal(await reason(proof, { now: T0 + 900 }), "proof_expired");
});

test("P7 how long a proof and a list may last", async () => {
  const day = 86_400;
  const made = (over) => createPaymentProof(input({}, over)).ok;
  assert.deepEqual([made({ not_after: T0 + 900 }), made({ not_after: T0 + 901 }), made({ not_after: T0 })], [true, false, false]);
  assert.deepEqual([made({ revocation_locator: LIST, not_after: T0 + 30 * day }), made({ revocation_locator: LIST, not_after: T0 + 30 * day + 1 })], [true, false]);
  const listed = (expires_at) => createRevocationList({ network: "eip155:8453", locator: LIST, epoch: 0, issued_at: T0, expires_at, revoked: [] }).ok;
  assert.deepEqual([listed(T0 + day), listed(T0 + day + 1), listed(T0)], [true, false, false]);
  // A payer that signs a longer one by hand is refused by the reader.
  const m = createPaymentProof(input());
  const long = { ...m.typed_data, message: { ...m.typed_data.message, not_after: BigInt(T0 + 901) } };
  assert.equal(await reason({ ...m.unsigned, not_after: T0 + 901, signature: await payer.signTypedData(long) }), "invalid_input");
});

test("P8 a revoked proof is refused, and so is a list that cannot be trusted", async () => {
  const { proof } = await make({}, { revocation_locator: LIST, not_after: T0 + 86_400 });
  const own = proof.proof_nonce;
  const strange = `0x${"11".repeat(32)}`;
  const at = async (l, over = {}) => reason(proof, { revocation_list: l, ...over });
  const good = await verifyPaymentProof(proof, options({ revocation_list: await list([strange]) }));
  assert.deepEqual([good.ok, good.list_epoch], [true, 5]);
  assert.equal(await at(await list([strange, own])), "revoked");
  // Once it is named in a list that the payer signed, an old list is enough.
  assert.equal(await at(await list([own]), { now: T0 + 4000, known_epoch: 9 }), "revoked");
  for (const l of [null, undefined, "x", [], {}, { ...(await list([])), more: 1 }]) assert.equal(await at(l), "revocation_unreadable");
  assert.equal(await at(await list([], { locator: "https://payer.example/b.json" })), "revocation_unreadable");
  assert.equal(await at(await list([], { network: "eip155:42220" })), "revocation_unreadable");
  assert.equal(await at(await list([], {}, other)), "invalid_signature");
  const full = await list([own]);
  for (const over of [{ revoked: [] }, { revoked: [strange] }, { epoch: 6 }, { issued_at: T0 - 1 }, { expires_at: T0 + 3601 }]) assert.equal(await at({ ...full, ...over }), "invalid_signature", JSON.stringify(over));
  for (const over of [{ revoked: ["0x1"] }, { revoked: null }, { epoch: -1 }, { epoch: "5" }, { expires_at: T0 + 86_401 }, { type: "payment_proof.v1" }]) assert.equal(await at({ ...full, ...over }), "revocation_unreadable", JSON.stringify(over));
  const empty = await list([]);
  assert.equal(await at(empty, { now: T0 + 3599 }), "ok");
  assert.equal(await at(empty, { now: T0 + 3600 }), "revocation_list_stale");
  assert.equal(await at(await list([], { issued_at: T0 + 1 })), "revocation_list_stale");
  assert.equal(await at(empty, { known_epoch: 5 }), "ok");
  assert.equal(await at(empty, { known_epoch: 6 }), "revocation_list_stale");
});

test("P9 a list holds 10,000 proofs, each once", async () => {
  const many = Array.from({ length: 10_001 }, (_, i) => `0x${i.toString(16).padStart(64, "0")}`);
  const over = { network: "eip155:8453", locator: LIST, epoch: 1, issued_at: T0, expires_at: T0 + 60 };
  assert.equal(createRevocationList({ ...over, revoked: many }).ok, false);
  const { proof } = await make({}, { revocation_locator: LIST });
  assert.equal(await reason(proof, { revocation_list: await list(many.slice(1)) }), "ok");
  assert.equal(createRevocationList({ ...over, revoked: [many[1], many[1]] }).unsigned.revoked.length, 1);
});

test("P10 a signature that pays is not a proof, and a proof signature is bound to its network", async () => {
  const m = createPaymentProof(input());
  const pay = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: ASSET }, primaryType: "TransferWithAuthorization",
    types: { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
    message: { from: payer.address, to: PAYEE.toLowerCase(), value: 1000000n, validAfter: 0n, validBefore: BigInt(T0 + 900), nonce: m.unsigned.proof_nonce },
  });
  assert.notEqual(await reason({ ...m.unsigned, signature: pay }), "ok");
  const elsewhere = await payer.signTypedData({ ...m.typed_data, domain: { ...m.typed_data.domain, chainId: 42220 } });
  assert.notEqual(await reason({ ...m.unsigned, signature: elsewhere }), "ok");
  assert.equal(m.typed_data.message.statement, "vet402.payment_proof.v1.disclose_only");
});

test("P11 values that cannot be proved are refused when the proof is made", () => {
  const bad = {
    amount: ["0", "01", "1.5", "-1", "", 5, "1\n"], asset: ["0x1", "USDC", `${ASSET}\n`], network: ["eip155:0", "base", "solana:x", "eip155:8453\n"],
    pay_to: ["", "0x"], resource: ["", "a\nb", "a\u202eb", "x".repeat(2049)], tx_hash: ["0x12", TX.slice(2)], tx_time: ["0", "now", T0],
  };
  for (const [name, values] of Object.entries(bad)) for (const value of values) assert.equal(createPaymentProof(input({ [name]: { value } })).ok, false, `${name} ${JSON.stringify(value)}`);
  for (const name of ["network", "tx_hash"]) assert.equal(createPaymentProof(input(hide(name))).ok, false, name);
  for (const name of Object.keys(FIELDS)) assert.equal(createPaymentProof(input({ [name]: undefined })).ok, name === "resource", name);
  assert.equal(createPaymentProof(input({ memo: { value: "x" } })).ok, false);
  assert.equal(createPaymentProof(input({ amount: { value: "1", hide: "yes" } })).ok, false);
  for (const audience of ["", "a\nb", "x".repeat(257), 1]) assert.equal(createPaymentProof(input({}, { audience })).ok, false);
  for (const revocation_locator of ["http://a.example/", "https://u:p@a.example/", "https://a.example/#x", "https://A.example/", "x", 1]) assert.equal(createPaymentProof(input({}, { revocation_locator })).ok, false, String(revocation_locator));
  for (const v of [null, undefined, {}, { fields: null }]) assert.equal(createPaymentProof(v).ok, false);
});

test("P12 a reader never gets an exception, and broken proofs are invalid_input", async () => {
  const { proof } = await make(hide("resource"));
  const getter = { ...proof };
  Object.defineProperty(getter, "audience", { enumerable: true, get: () => "auditor" });
  const loop = { ...proof };
  loop.fields = loop;
  const fields = (over) => ({ ...proof, fields: { ...proof.fields, ...over } });
  const cases = [
    null, undefined, 1, "x", [], {}, [proof], new Map(), Object.assign(Object.create({}), proof), getter, loop,
    new Proxy({}, { ownKeys: () => { throw new Error("no"); } }), { ...proof, more: 1 }, { ...proof, type: "payment_proof.v2" }, { ...proof, fields: null }, { ...proof, fields: [] },
    { ...proof, not_before: "1" }, { ...proof, not_after: 1e300 }, { ...proof, proof_nonce: "0x1" }, { ...proof, proof_nonce: proof.proof_nonce.toUpperCase() }, { ...proof, audience: 1n }, { ...proof, revocation_locator: undefined },
    ...Object.keys(proof).map((k) => without(proof, k)), ...["amount", "network", "tx_hash"].map((k) => ({ ...proof, fields: without(proof.fields, k) })),
    fields({ memo: { mode: "hidden", commitment: `0x${"1".repeat(64)}` } }), fields({ amount: null }), fields({ amount: { mode: "other" } }), fields({ amount: { ...proof.fields.amount, more: 1 } }),
    fields({ network: { mode: "hidden", commitment: `0x${"1".repeat(64)}` } }), fields({ tx_hash: { mode: "hidden", commitment: `0x${"1".repeat(64)}` } }),
    fields({ resource: { ...proof.fields.resource, value: "told anyway" } }), fields({ pay_to: { ...proof.fields.pay_to, value: PAYEE } }), fields({ amount: { ...proof.fields.amount, value: "x".repeat(9000) } }),
  ];
  for (const [i, c] of cases.entries()) assert.equal(await reason(c), "invalid_input", `case ${i}`);
  for (const signature of ["", "0x", `0x${"0".repeat(130)}`, `0x${"f".repeat(130)}`, `${proof.signature}00`, 1, null]) assert.equal(await reason({ ...proof, signature }), "invalid_signature", String(signature));
  for (const over of [{ now: NaN }, { now: "1" }, { audience: "" }, { known_epoch: undefined }, { known_epoch: -1 }]) assert.equal(await reason(proof, over), "invalid_input", JSON.stringify(over));
  assert.deepEqual(await verifyPaymentProof(proof, null), { ok: false, reason: "invalid_input" });
});

test("P12b a refusal is a new object each time, and a long text is refused before it is copied", async () => {
  const first = createPaymentProof(null);
  first.ok = true;
  assert.deepEqual(createPaymentProof(null), { ok: false, reason: "invalid_input" });
  assert.deepEqual(createRevocationList(null), { ok: false, reason: "invalid_input" });
  const { proof } = await make();
  const original = JSON.stringify;
  let longest = 0;
  JSON.stringify = (...args) => { const out = original(...args); longest = Math.max(longest, out?.length ?? 0); return out; };
  try {
    assert.equal(await reason({ ...proof, audience: "a".repeat(1_000_000) }), "invalid_input");
  } finally {
    JSON.stringify = original;
  }
  assert.ok(longest < 1_000_000, `${longest}`);
});

test("P13 the code reads no network, file, clock or environment, and is not in the package yet", () => {
  const dir = new URL("../src/payment-proof/", import.meta.url);
  for (const file of readdirSync(dir)) assert.doesNotMatch(readFileSync(new URL(file, dir), "utf8"), /fetch\(|node:fs|node:http|process\.env|Date\.now|new Date|privateKey/, file);
  const root = new URL("../", import.meta.url);
  assert.ok(!readFileSync(new URL("package.json", root), "utf8").includes("payment-proof"));
  assert.ok(!readFileSync(new URL("src/index.ts", root), "utf8").includes("payment-proof"));
});

test("P14 exactly what the wallet signs, worked out here without the module", () => {
  const sha = (v) => `0x${createHash("sha256").update(JSON.stringify(v)).digest("hex")}`;
  const m = createPaymentProof(input(hide("resource"), { revocation_locator: LIST }));
  const normal = { ...Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [k, v.value])), asset: ASSET.toLowerCase(), pay_to: PAYEE.toLowerCase(), tx_hash: TX.toLowerCase() };
  const commitments = ["amount", "asset", "network", "pay_to", "resource", "tx_hash", "tx_time"].map((name) => {
    const salt = m.unsigned.fields[name].salt ?? m.kept[name].salt;
    return [name, name === "resource" ? "hidden" : "shown", sha(["vet402.payment_proof.field.v1", name, normal[name], salt])];
  });
  assert.equal(m.unsigned.fields.resource.commitment, commitments[4][2]);
  const domain = { name: "Vet402PaymentProof", version: "1", chainId: 8453, verifyingContract: `0x${"0".repeat(40)}` };
  assert.deepEqual(m.typed_data.domain, domain);
  assert.deepEqual(m.typed_data.message, {
    statement: "vet402.payment_proof.v1.disclose_only", proof_nonce: m.unsigned.proof_nonce, audience: "auditor", not_before: BigInt(T0), not_after: BigInt(T0 + 900),
    field_root: sha(["vet402.payment_proof.fields.v1", commitments]), revocation_locator: LIST,
  });
  assert.deepEqual(m.typed_data.types.PaymentProof.map((f) => f.name), Object.keys(m.typed_data.message));
  const nonce = `0x${"11".repeat(32)}`;
  const l = createRevocationList({ network: "eip155:42220", locator: LIST, epoch: 5, issued_at: T0, expires_at: T0 + 60, revoked: [nonce] }).typed_data;
  assert.deepEqual(l.domain, { ...domain, chainId: 42220 });
  assert.deepEqual(l.message, { statement: "vet402.payment_proof_revocations.v1.publish_only", epoch: 5n, issued_at: BigInt(T0), expires_at: BigInt(T0 + 60), locator: LIST, revoked_root: sha(["vet402.payment_proof.revoked.v1", [nonce]]) });
  assert.deepEqual(l.types.RevocationList.map((f) => f.name), Object.keys(l.message));
});

test("P15 a proof over 8,192 bytes is refused on both sides", async () => {
  const value = "😀".repeat(2048);
  assert.equal(createPaymentProof(input({ resource: { value } })).ok, false);
  const { proof } = await make();
  assert.equal(await reason({ ...proof, fields: { ...proof.fields, resource: { ...proof.fields.resource, value } } }), "invalid_input");
});
