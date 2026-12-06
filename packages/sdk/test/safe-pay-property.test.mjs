// safePay property test. fast-check is not a dependency of this repository, so the generator is a seeded
// PRNG (mulberry32): every case is replayable from its seed, printed on failure.
//
// For any mix of verdicts, input shape hashes, networks, prices, seller answers and options:
//   P1 at most one payment succeeds (the seller answered a paid request with success)
//   P2 at most one authorization is signed
//   P3 the total signed is at most maxUsd, and spentUsd reports exactly that total
//   P4 pay() is called at most maxAttempts times
//   P5 an alternative is paid only when both input shape hashes are present and equal
import test from "node:test";
import assert from "node:assert/strict";
import { safePay } from "../dist/index.js";
import { world, payToOf, prng } from "./_safe-pay-harness.mjs";

const RUNS = 1000;
const H = "f".repeat(64);
const H2 = "e".repeat(64);

function scenario(seed) {
  const rnd = prng(seed);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const n = 1 + Math.floor(rnd() * 6);
  const urls = Array.from({ length: n }, (_, i) => `https://s${i}.example/v1/q`);
  const hashes = [null, undefined, H, H, H, H, H, H, H2];
  const sellers = {};
  urls.forEach((url, i) => {
    sellers[url] = {
      verdict: pick(i === 0 ? ["ALLOW", "WARN", "WARN", "BLOCK", "BLOCK", "BLOCK", "BLOCK", "NONE", "DEGRADED", "GARBLED"] : ["ALLOW", "ALLOW", "WARN", "BLOCK", "DEGRADED", "NONE"]),
      amount: String(rnd() < 0.7 ? pick([1, 5000, 10000, 50000]) : pick([250000, 400000, 600000, 999999, 1000000, 1500000])),
      payTo: payToOf(i),
      hash: pick(hashes),
      paid: pick(["ok", "ok", "fail500", "noTx", "empty", "wrongType"]),
      free: rnd() < 0.05,
    };
  });
  const others = urls.slice(1).filter(() => rnd() < 0.8);
  for (let i = others.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [others[i], others[j]] = [others[j], others[i]];
  }
  sellers[urls[0]].alternatives = others.map((url) => ({
    url,
    hash: rnd() < 0.85 ? sellers[url].hash : pick(hashes),
    network: pick(["eip155:8453", "eip155:8453", "eip155:8453", "base", null, "eip155:42161"]),
  }));
  const maxUsd = rnd() < 0.15 ? pick([0.000001, 0.005, 0.01]) : pick([0.3, 0.5, 1, 2, Math.max(0.000001, Number((rnd() * 2).toFixed(rnd() < 0.5 ? 2 : 7)))]);
  const options = {
    maxUsd,
    maxAttempts: 1 + Math.floor(rnd() * 5),
    fallback: pick(["same-use", "same-use", "off"]),
    onDegraded: pick(["stop", "next"]),
  };
  return { urls, sellers, options };
}

export { scenario };
test(`P1-P5 hold for ${RUNS} random scenarios`, async () => {
  let paidRuns = 0;
  let altPaidRuns = 0;
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const { urls, sellers, options } = scenario(seed);
    const w = world(sellers);
    const r = await safePay(urls[0], undefined, { ...options, account: w.signer, fetch: w.fetchImpl });
    const ctx = `seed=${seed} options=${JSON.stringify(options)} status=${r.status}`;
    assert.ok(w.seen.successfulPayments <= 1, `P1 ${ctx}`);
    assert.ok(w.seen.eip3009.length <= 1, `P2 ${ctx}`);
    const signedMicros = w.seen.eip3009.reduce((s, x) => s + Number(x.value), 0);
    assert.ok(signedMicros / 1_000_000 <= options.maxUsd, `P3 total ${signedMicros} ${ctx}`);
    assert.equal(Math.round(r.spentUsd * 1_000_000), signedMicros, `P3 spentUsd ${ctx}`);
    assert.ok(r.spentUsd <= options.maxUsd, `P3 spentUsd cap ${ctx}`);
    assert.ok(r.attempts.length <= options.maxAttempts, `P4 ${ctx}`);
    assert.ok(r.attempts.filter((a) => a.paid).length <= 1, `P1 attempts ${ctx}`);
    const subject = sellers[urls[0]].hash;
    for (const a of r.attempts.filter((x) => x.role === "alternative")) {
      const row = sellers[urls[0]].alternatives.find((x) => x.url === a.url);
      assert.ok(typeof subject === "string" && row.hash === subject, `P5 ${a.url} ${ctx}`);
      if (a.signed) assert.equal(sellers[a.url].hash, subject, `P5 own decision ${ctx}`);
    }
    if (r.status === "paid") {
      paidRuns += 1;
      assert.ok(r.finalUrl !== null, ctx);
      if (r.finalUrl !== urls[0]) altPaidRuns += 1;
    }
  }
  // The generator must reach the interesting cases, or the properties above prove little.
  assert.ok(paidRuns >= RUNS / 20, `only ${paidRuns} paid runs`);
  assert.ok(altPaidRuns >= RUNS / 50, `only ${altPaidRuns} runs paid an alternative`);
});
