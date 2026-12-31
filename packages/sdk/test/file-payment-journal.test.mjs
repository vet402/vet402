import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testMkdtemp } from "./helpers/mkdtemp-track.mjs";
import { createFilePaymentJournal } from "../dist/index.js";

test("ENOTDIR journal path: get is null, list is [], put throws", async () => {
  const file = join(tmpdir(), `journal-file-${process.pid}.json`);
  writeFileSync(file, "{}");
  const j = createFilePaymentJournal(file);
  assert.equal(await j.get("any-key"), null);
  assert.deepEqual(await j.list(), []);
  await assert.rejects(
    j.put("key", {
      idempotencyKey: "key",
      resource: "https://x.example/",
      network: "eip155:8453",
      chainId: 8453,
      payer: "0xDB62BD202914609830fA656F87996b91be3Aa673",
      payTo: "0x36038e1d712c5e39f35952164ec58ec2b96caee7",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      amount: "10000",
      nonce: `0x${"a".repeat(64)}`,
      validAfter: "0",
      validBefore: "9999999999",
      recordedAt: new Date().toISOString(),
      state: "signing",
      txHash: null,
    }),
    (err) => String(err).includes("ENOTDIR"),
  );
});

test("a directory journal reads and writes records", async () => {
  const dir = testMkdtemp("fpj-");
  const j = createFilePaymentJournal(dir);
  const row = {
    idempotencyKey: "job",
    resource: "https://a.example/",
    network: "eip155:8453",
    chainId: 8453,
    payer: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    payTo: "0x36038e1d712c5e39f35952164ec58ec2b96caee7",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    amount: "10000",
    nonce: `0x${"b".repeat(64)}`,
    validAfter: "0",
    validBefore: "9999999999",
    recordedAt: new Date().toISOString(),
    state: "signing",
    txHash: null,
  };
  await j.put("job", row);
  const got = await j.get("job");
  assert.equal(got?.nonce, row.nonce);
  const listed = await j.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].nonce, row.nonce);
});