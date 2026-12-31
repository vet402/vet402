// A caller who pays on Base gets what 0.16.0 gave: the same signature request, the same requests in the same order, the
// same answers, the same ledger rows and records. `fixtures/base-parity-0.16.0.json` was written by the published 0.16.0
// (`node test/_base-parity.mjs <its dist>`). It is not written again.
//
// What may differ, and nothing else:
//   1. `jobKeys` on the ledger has the key of the same request on Celo (two when another seller is paid)
//   2. the journal is read under those keys too
//   3. the delivery marks of the other chain are read, once when the call starts and once before the wallet is asked
//   4. a delivery without a ledger row writes one mark
// With a journal that has `create` and `swap`, as the file journal has, also:
//   5. the delivery marks of Base are read at the same two moments
//   6. every delivery writes one mark
//   7. safePay reads the record of the first request once more, right before it writes it for another seller
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { paymentRequestKey } from "../dist/index.js";
import { spendLedgerRequestKey } from "../dist/payment-guard.js";
import { ALTERNATIVE, runScene, SELLER, unpacked } from "./_base-parity.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const before = unpacked(JSON.parse(readFileSync(join(here, "fixtures/base-parity-0.16.0.json"), "utf8")));
const payer = before["pay: paid"].events.find((e) => e.wallet).wallet.message.from;

async function keysOn(network, resource, named) {
  const request = { ...(named ? { idempotencyKey: "order-1" } : {}), network, payer, resource, request: { method: "GET" } };
  const key = await paymentRequestKey(request);
  const ledger = await spendLedgerRequestKey(key, named, network, payer);
  return { key, ledger, mark: `done:${ledger}` };
}

/** Takes away the allowed differences and counts them. Everything that is left must be equal. */
function withoutAllowed(scene, was, celo, base, named, once) {
  const seen = { siblingReads: 0, markReads: 0, ownMarkReads: 0, firstReads: 0, markWrites: 0 };
  const jobKeys = (o) => {
    if (!Array.isArray(o?.jobKeys)) return o;
    const extra = o.jobKeys.filter((k) => celo.some((c) => c.ledger === k));
    seen.jobKeys = Math.max(seen.jobKeys ?? 0, extra.length);
    return { ...o, jobKeys: o.jobKeys.filter((k) => !extra.includes(k)) };
  };
  const events = [];
  const old = was.events.map((e) => JSON.stringify(e));
  for (const [i, e] of scene.events.entries()) {
    const next = scene.events[i + 1];
    if (e.journal === "get" && celo.some((c) => c.mark === e.key)) seen.markReads += 1;
    else if (once && e.journal === "get" && base.some((b) => b.mark === e.key)) seen.ownMarkReads += 1;
    else if (once && base.length > 1 && e.journal === "get" && e.key === base[0].key && next.journal === "put" && next.key === e.key && next.record.state === "signing") seen.firstReads += 1;
    else if (e.journal === "put" && base.some((b) => b.mark === e.key)) {
      assert.equal(e.record.state, "paid");
      assert.equal(e.record.delivered, true);
      seen.markWrites += 1;
    } else if (e.journal === "get" && !named && celo.some((c) => c.key === e.key)) seen.siblingReads += 1;
    // A name is the same key on both chains, so its record is the one that is read again.
    else if (e.journal === "get" && named && e.key === "order-1" && old[events.length] !== JSON.stringify(e)) seen.siblingReads += 1;
    else events.push(e.ledger === undefined ? e : { ...e, input: jobKeys(e.input) });
  }
  return {
    seen,
    scene: {
      events,
      rows: scene.rows.map(jobKeys),
      records: scene.records,
    },
  };
}

test("the sample has every function in every situation", () => {
  assert.equal(Object.keys(before).length, 58);
});

for (const [name, was] of Object.entries(before)) for (const once of [false, true]) {
  // findAndPay and findAndBuy take no journal.
  if (once && !was.events.some((e) => e.journal)) continue;
  test(`base parity: ${name}${once ? " (conditional writes)" : ""}`, async () => {
    const [fn, situation] = name.split(": ");
    const named = situation.startsWith("named");
    const urls = situation.startsWith("alternative") ? [SELLER, ALTERNATIVE] : [SELLER];
    const celo = await Promise.all(urls.map((u) => keysOn("eip155:42220", u, named)));
    const base = await Promise.all(urls.map((u) => keysOn("eip155:8453", u, named)));
    const now = JSON.parse(JSON.stringify(await runScene(join(here, "../dist"), fn, situation, { conditional: once })));
    const { scene, seen } = withoutAllowed(now, was, celo, base, named, once);
    assert.deepEqual(scene, was);

    const payments = was.events.filter((e) => e.wallet?.primaryType === "TransferWithAuthorization").length;
    const reserved = was.events.filter((e) => e.ledger === "reservePayment").length;
    const withJournal = was.events.some((e) => e.journal);
    const delivered = was.events.filter((e) => e.result?.status === "paid").length;
    const rowless = situation === "ledger_busy" || situation.includes("no_ledger");
    assert.equal(seen.jobKeys ?? 0, reserved > 0 ? urls.length : 0, "the ledger names the request on the other chain");
    assert.equal(seen.firstReads, once && urls.length > 1 ? payments : 0);
    if (!withJournal || named) assert.equal(seen.markReads + seen.ownMarkReads + seen.markWrites, 0);
    else {
      assert.equal(seen.markReads, 2 + (urls.length - 1) * payments + urls.length * payments, "one read when a call starts, one before the wallet");
      assert.equal(seen.ownMarkReads, once ? seen.markReads : 0);
      assert.equal(seen.markWrites, rowless || once ? delivered * (once ? urls.length : 1) : 0, once ? "every delivery is marked" : "only a delivery without a ledger row is marked");
    }
    if (named) assert.ok(seen.siblingReads <= 2 * payments, `${seen.siblingReads} reads of a named record`);
  });
}
