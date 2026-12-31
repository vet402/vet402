// ============================================================
// 配達の包含証明（2026-12-08 唸らせる案 ③・段1）の DB 統合試験。
// 既存の購入行から受領証を出し、日を封印し、証明 API の答えを検証 CLI（cli/verify-proof.ts）が公開の API だけで ok と言う。
// 1 文字変えた受領証・別の行の証明は mismatch。行を足す日より前の日のバイト列は変わらない。
// Run: createdb -h localhost vt_proof && npx drizzle-kit push --force --url postgres://localhost/vt_proof \
//        --dialect postgresql --schema ./src/lib/db/schema.ts
//      TEST_DATABASE_URL=postgres://localhost/vt_proof \
//        npx tsx --test --test-concurrency=1 --test-force-exit tests/inclusion-proof.pg.test.ts
// ============================================================
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { trackedMkdtempSync } from "./_vet402-tmp";
import { promisify } from "node:util";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { awayFromUtcMidnight } from "./helpers/utc-midnight";

const TEST_DB = process.env.TEST_DATABASE_URL;
const run = promisify(execFile);
// 今日の日付の受領証で CLI を通すため、CLI の「証明が出る最初の日」（本番は 2026-12-10）を前へ動かす。execFile の子にも渡る。
process.env.VET402_VERIFY_PROOF_FROM_DAY_FOR_TESTS = "2000-01-01";

if (!TEST_DB) {
  test("inclusion proof pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  // 2026-12-09（監査 2 回目 R16）: 今日は試験ごとに取り直す。ファイルの頭で 1 回だけ取ると、走っている間に UTC 0 時を
  // またいだ後の試験が前日の日付で種を入れ、封印・証明の日とずれて落ちる。境の直前（1 試験の長さ＝CLI を含めて 90 秒）
  // なら境の後まで待ってから取る。
  let today = new Date().toISOString().slice(0, 10);
  beforeEach(async () => {
    await awayFromUtcMidnight(90_000);
    today = new Date().toISOString().slice(0, 10);
  });

  // 今日の日付の受領証を残すと、後に走る pg 試験（今日の日次のバイト列を比べるもの）が受領証の行を拾う。
  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, purchase_receipts, ledger_anchors, ip_rate_limits`);
  });

  async function setup() {
    const { privateKey } = generateKeyPairSync("ed25519");
    process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    const { resetResponseSigningCacheForTests } = await import("@/lib/signing/response-signature");
    resetResponseSigningCacheForTests();
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, purchase_receipts, ledger_anchors, ip_rate_limits`);
    // CLI は固定の nonce 117（2026-12-07 の刻印）から刻む財布の全 tx を照らすので、12-07 の行を一覧に置き、差し替えの RPC の nonce 117 に合わせる。
    await db.execute(sql`INSERT INTO ledger_anchors (day, root_hash, prev_root, entry_count, anchored_tx) VALUES ('2026-12-07', ${D1207_ROOT}, NULL, 0, ${D1207_HASH})`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "proof.example/api/quote",
        resourceUrl: "https://proof.example/api/quote",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"c".repeat(40)}`,
      })
      .returning();
    // 1 時間前が UTC の前日に落ちる 00:00〜01:00 UTC でも、同じ UTC 日に置く（2026-12-09 CI が 00:13Z に落ちた）。
    const at = new Date(Math.max(Date.now() - 3_600_000, Date.parse(`${today}T00:00:01Z`)));
    const ids: string[] = [];
    // 3 行（奇数の葉）。settled 2・settle_failed 1。
    for (let i = 0; i < 3; i++) {
      const [row] = await db
        .insert(schema.x402L1Purchases)
        .values({
          endpointId: ep.id,
          status: i === 2 ? "settle_failed" : "settled",
          network: "eip155:8453",
          asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          payTo: `0x${"c".repeat(40)}`,
          amountUnits: "1000",
          spentUnits: "1000",
          payer: `0x${"a".repeat(40)}`,
          txHash: `0x${String(i + 1).repeat(64)}`,
          httpStatusPaid: 200,
          payloadNonEmpty: true,
          contentTypeMatch: true,
          attemptedAt: new Date(at.getTime() + i * 60_000),
          settlementVerified: i !== 2,
        })
        .returning();
      ids.push(row.id);
    }
    const { issuePurchaseReceipts } = await import("@/lib/receipts/purchase-receipt-store");
    const issued = await issuePurchaseReceipts(db);
    assert.equal(issued.issued, 3);
    return { db, sql, ids };
  }

  /** 公開の 4 つの route を、そのまま HTTP で出す（CLI は本番と同じ URL の形で取りに来る）。 */
  /** 差し替えの Base RPC が返す tx（null なら tx が無い）。CLI には常に --rpc <手元>/rpc を渡し、本物の Base には出ない。 */
  /**
   * 刻む財布は 2 つ。2026-12-29 までの財布: ブロック 0 に nonce 117（2026-12-07 の刻印・一覧の 12-07 の行が指す）。
   * 2026-12-30 からの財布（今日の担当）: ブロック 1 に nonce 0（この日の刻印・tx、hash は TX_HASH）、after があればブロック 2 に nonce 1。
   * nonce は本物の RPC と同じく住所とブロックごとに数える（一覧に無い nonce を探す二分探索のため）。
   */
  const TX_HASH = `0x${"ab".repeat(32)}`;
  const D1207_HASH = `0x${"9a".repeat(32)}`;
  const D1207_ROOT = "7".repeat(64);
  const AFTER_HASH = `0x${"bc".repeat(32)}`;
  const OP = "0xd9dee7e9382a73b365845cc8a989df26b2386354";
  const OP_NOW = "0xdca32c99bd3706edf7952a1a47385d9c008cdce9";
  const fakeChain: { tx: Record<string, unknown> | null; status: string; after: Record<string, unknown> | null } = {
    tx: null,
    status: "0x1",
    after: null,
  };
  function fakeRpc(method: string, params: unknown[]): unknown {
    const d1207 = { from: OP, to: OP, value: "0x0", input: `0x${Buffer.from(`vet402-anchor:v1:2026-12-07:${D1207_ROOT}`, "utf8").toString("hex")}` };
    const rows: [string, number, Record<string, unknown> | null, string, string, number][] = [
      [D1207_HASH, 0, d1207, "0x1", OP, 117],
      [TX_HASH, 1, fakeChain.tx, fakeChain.status, OP_NOW, 0],
      [AFTER_HASH, 2, fakeChain.after, "0x1", OP_NOW, 1],
    ];
    const live = rows.filter((r) => r[2] !== null);
    const view = ([hash, i, tx, , , nonce]: (typeof rows)[number]) => ({ hash, blockNumber: `0x${i.toString(16)}`, nonce: `0x${nonce.toString(16)}`, ...tx });
    const countAt = (owner: string, b: number) => Math.max(0, ...live.filter((r) => r[4] === owner && r[1] <= b).map((r) => r[5] + 1));
    const p0 = String(params[0] ?? "");
    switch (method) {
      case "eth_chainId":
        return "0x2105";
      case "eth_blockNumber":
        return "0x3";
      case "eth_getTransactionCount":
        return `0x${countAt(p0.toLowerCase(), params[1] === "latest" ? 3 : Number(BigInt(String(params[1])))).toString(16)}`;
      case "eth_getTransactionByHash": {
        const r = live.find((x) => x[0] === p0);
        return r ? view(r) : null;
      }
      case "eth_getTransactionReceipt": {
        const r = live.find((x) => x[0] === p0);
        return r ? { status: r[3] } : null;
      }
      case "eth_getBlockByNumber": {
        const b = Number(BigInt(p0));
        return { timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`, transactions: params[1] === true ? live.filter((r) => r[1] === b).map(view) : [] };
      }
      default:
        throw new Error(`unexpected ${method}`);
    }
  }

  async function serve(): Promise<{ server: Server; base: string }> {
    const { GET: proofGET } = await import("@/app/api/v1/receipts/[purchaseId]/proof/route");
    const { GET: keysGET } = await import("@/app/.well-known/vet402-keys.json/route");
    const { GET: dayGET } = await import("@/app/api/v1/observatory/anchors/day/route");
    const { GET: anchorsGET } = await import("@/app/api/v1/observatory/anchors/route");
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const nreq = new NextRequest(url.toString());
      let out: Response;
      const m = /^\/api\/v1\/receipts\/([^/]+)\/proof$/.exec(url.pathname);
      if (url.pathname === "/rpc") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        // CLI は配列（JSON-RPC のバッチ）で送る。1 件の形も受ける。
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: number; method: string; params?: unknown[] } | { id: number; method: string; params?: unknown[] }[];
        const answer = (call: { id: number; method: string; params?: unknown[] }) => ({ jsonrpc: "2.0", id: call.id, result: fakeRpc(call.method, call.params ?? []) });
        out = Response.json(Array.isArray(body) ? body.map(answer) : answer(body));
      } else if (m) out = await proofGET(nreq, { params: Promise.resolve({ purchaseId: decodeURIComponent(m[1]) }) });
      else if (url.pathname === "/.well-known/vet402-keys.json") out = await keysGET();
      else if (url.pathname === "/api/v1/observatory/anchors/day") out = await dayGET(nreq);
      else if (url.pathname === "/api/v1/observatory/anchors") out = await anchorsGET(nreq);
      else out = new Response("not found", { status: 404 });
      res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
      res.end(Buffer.from(await out.arrayBuffer()));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address() as { port: number };
    return { server, base: `http://127.0.0.1:${addr.port}` };
  }

  /** 試験の鍵（本番の固定の鍵ではない）を、利用者が自分で保存した鍵の束として渡す。pinned: false なら固定の鍵のまま走らせる。 */
  async function cli(id: string, base: string, extra: string[] = [], pinned = true): Promise<{ code: number; out: string }> {
    // 公開 route の IP 枠（anchors/day は 1 分 10 回）を、CLI を何度も走らせる試験のために毎回空ける。
    {
      const { getDb } = await import("@/lib/db/client");
      const { sql } = await import("drizzle-orm");
      await getDb()!.execute(sql`TRUNCATE ip_rate_limits`);
    }
    const keyArgs: string[] = [];
    if (pinned) {
      const { getResponseSigningJwks } = await import("@/lib/signing/response-signature");
      const file = join(trackedMkdtempSync("vt-proof-keys-"), "keys.json");
      writeFileSync(file, JSON.stringify(getResponseSigningJwks()));
      keyArgs.push("--trust-key-file", file);
    }
    try {
      const { stdout } = await run(
        "npx",
        ["tsx", join(process.cwd(), "cli/verify-proof.ts"), id, "--base", base, "--rpc", `${base}/rpc`, ...keyArgs, ...extra],
        { encoding: "utf8" },
      );
      return { code: 0, out: stdout };
    } catch (e) {
      const err = e as { code?: number; stdout?: string; stderr?: string };
      return { code: err.code ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
    }
  }

  test("既存の行: 封印前は not_sealed_yet、封印後は証明が出て、検証 CLI が公開 API だけで ok を返す", async () => {
    const { setMerkleRootLineFromDayForTests } = await import("@/lib/receipts/inclusion-proof");
    setMerkleRootLineFromDayForTests(today);
    const { server, base } = await serve();
    try {
      const { ids } = await setup();
      const { anchorDay } = await import("@/lib/observatory/anchors");
      const before = await fetch(`${base}/api/v1/receipts/${ids[0]}/proof`);
      assert.equal(before.status, 404);
      assert.equal(((await before.json()) as { error: string }).error, "not_sealed_yet");

      const anchored = await anchorDay(today);
      assert.equal(anchored.status, "created");
      const dayText = await (await fetch(`${base}/api/v1/observatory/anchors/day?day=${today}`)).text();
      const last = dayText.split("\n").at(-1)!;
      assert.match(last, /^merkle-root:v1:[0-9a-f]{64}$/, "封印したバイト列の最後の行が merkle-root");

      const res = await fetch(`${base}/api/v1/receipts/${ids[0]}/proof`);
      assert.equal(res.status, 200);
      const b = (await res.json()) as { leaf_count: number; merkle_root: string; anchor: { root_hash: string } };
      assert.equal(b.leaf_count, 3);
      assert.equal(last, `merkle-root:v1:${b.merkle_root}`);
      assert.equal(b.anchor.root_hash, anchored.rootHash);

      // Base への刻印がまだ無い: ok だが「Base とは照合していない」と言う。--require-onchain なら exit 2。
      for (const id of ids) {
        const r = await cli(id, base);
        assert.equal(r.code, 0, r.out);
        assert.match(r.out.trim().split("\n").at(-1)!, /^ok \(not yet anchored on Base, receipt as vet402 serves it now.*not against Base/, r.out);
      }
      const strict = await cli(ids[0], base, ["--require-onchain"]);
      assert.equal(strict.code, 2, strict.out);
      // 敵対: vet402 が鍵ごと差し替えた（この試験のサーバは本番の固定の鍵でない鍵で署名し、その鍵を配る）→ 固定の鍵のままの CLI は mismatch。
      const swapped = await cli(ids[0], base, [], false);
      assert.equal(swapped.code, 1, swapped.out);
      assert.match(swapped.out, /FAIL signing_key kid \S+ is not a pinned key/);
      assert.equal(swapped.out.trim().split("\n").at(-1), "mismatch", swapped.out);

      // 刻印あり: /anchors の anchoredTx を差し替えの RPC で読み、作り直した root と一致 → ok (on-chain)。
      const { getDb } = await import("@/lib/db/client");
      const { sql } = await import("drizzle-orm");
      const txHash = TX_HASH;
      await getDb()!.execute(sql`UPDATE ledger_anchors SET anchored_tx = ${txHash} WHERE day = ${today}`);
      const op = OP_NOW;
      const calldata = (root: string, day = today) => `0x${Buffer.from(`vet402-anchor:v1:${day}:${root}`, "utf8").toString("hex")}`;
      fakeChain.tx = { from: op, to: op, value: "0x0", input: calldata(anchored.rootHash) };
      fakeChain.status = "0x1";
      fakeChain.after = null;
      // 照合は本番の既定のまま（2026-12-07・nonce 117 から）。後ろの日を --nonce-check-from に渡しても 117 から動かない。
      const refArgs = ["--nonce-check-from", today];
      const noCopy = await cli(ids[0], base, refArgs);
      assert.equal(noCopy.code, 0, noCopy.out);
      assert.equal(noCopy.out.trim().split("\n").at(-1), "ok (on-chain, receipt as vet402 serves it now, not compared with a copy you saved)", noCopy.out);
      assert.match(noCopy.out, /PASS anchor_nonce/);
      // 写し: 受け取ったときに GET /api/v1/receipts/{id} の current を保存しておいた物。
      const { GET: oneGET } = await import("@/app/api/v1/receipts/[purchaseId]/route");
      const saved = (await (
        await oneGET(new NextRequest(`http://localhost/api/v1/receipts/${ids[0]}`), { params: Promise.resolve({ purchaseId: ids[0] }) })
      ).json()) as { current: { receipt: unknown; receipt_sha256: string } };
      const copyFile = join(trackedMkdtempSync("vt-proof-copy-"), "receipt.json");
      writeFileSync(copyFile, JSON.stringify(saved.current));
      const onchain = await cli(ids[0], base, [...refArgs, "--receipt-file", copyFile]);
      assert.equal(onchain.code, 0, onchain.out);
      assert.equal(onchain.out.trim().split("\n").at(-1), "ok (on-chain)", onchain.out);
      assert.match(onchain.out, /PASS held_copy/);
      const bySha = await cli(ids[0], base, [...refArgs, "--receipt-sha256", saved.current.receipt_sha256]);
      assert.equal(bySha.out.trim().split("\n").at(-1), "ok (on-chain)", bySha.out);
      // 別の写し（他の購入の受領証の sha）を渡すと、vet402 はその購入の受領証として出せず落ちる。
      const otherSha = await cli(ids[0], base, [...refArgs, "--receipt-sha256", "f".repeat(64)]);
      assert.equal(otherSha.code, 1, otherSha.out);
      // 刻む財布がこの日の刻印の次に刻印以外の取引を送っている → mismatch。
      fakeChain.after = { from: op, to: `0x${"3".repeat(40)}`, value: "0x0", input: "0x" };
      const gap = await cli(ids[0], base, [...refArgs, "--receipt-file", copyFile]);
      assert.equal(gap.code, 1, gap.out);
      assert.match(gap.out, /FAIL anchor_nonce .*not an anchor/);
      // 次の日の刻印は Base にあるが /anchors にまだ無い（刻印の直後・CDN のキャッシュ）→ mismatch にせず retry（exit 4）。
      const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      fakeChain.after = { from: op, to: op, value: "0x0", input: calldata("2".repeat(64), tomorrow) };
      const stale = await cli(ids[0], base, [...refArgs, "--receipt-file", copyFile]);
      assert.equal(stale.code, 4, stale.out);
      assert.match(stale.out.trim().split("\n").at(-1) ?? "", /^retry \(/);
      fakeChain.after = null;
      // 4周目 S2: 一覧から刻印を隠す（anchored_tx を NULL に）。Base には刻印がある → ok を出さない。
      await getDb()!.execute(sql`UPDATE ledger_anchors SET anchored_tx = NULL WHERE day = ${today}`);
      const hiddenSame = await cli(ids[0], base, [...refArgs, "--receipt-file", copyFile]);
      assert.equal(hiddenSame.code, 4, hiddenSame.out); // 同じ root・刻印の直後: 一覧のキャッシュかもしれないので retry
      fakeChain.tx = { from: op, to: op, value: "0x0", input: calldata("0".repeat(64)) };
      const hiddenOther = await cli(ids[0], base, [...refArgs, "--receipt-file", copyFile]);
      assert.equal(hiddenOther.code, 1, hiddenOther.out); // 別の root: mismatch
      assert.match(hiddenOther.out, /FAIL anchor_nonce .*another root than the day bytes you were served/);
      fakeChain.tx = null;
      const notYet = await cli(ids[0], base, [...refArgs, "--receipt-file", copyFile]);
      assert.equal(notYet.code, 0, notYet.out); // Base にも無い: ok (not yet anchored)、走査したと書く
      assert.match(notYet.out.trim().split("\n").at(-1) ?? "", /^ok \(not yet anchored on Base\).*since nonce 0/);
      await getDb()!.execute(sql`UPDATE ledger_anchors SET anchored_tx = ${txHash} WHERE day = ${today}`);
      fakeChain.tx = { from: op, to: op, value: "0x0", input: calldata(anchored.rootHash) };
      // Base の root が違う（vet402 が /anchors の root を作り直しても、Base の刻印と合わなければ落ちる）。
      fakeChain.tx = { from: op, to: op, value: "0x0", input: calldata("0".repeat(64)) };
      const wrong = await cli(ids[0], base, refArgs);
      assert.equal(wrong.code, 1, wrong.out);
      assert.equal(wrong.out.trim().split("\n").at(-1), "mismatch", wrong.out);
      fakeChain.tx = null;
    } finally {
      server.close();
      setMerkleRootLineFromDayForTests(undefined);
    }
  });

  test("1 文字変えた受領証・別の行の証明・書き換えた日のバイト列は mismatch", async () => {
    const { setMerkleRootLineFromDayForTests } = await import("@/lib/receipts/inclusion-proof");
    setMerkleRootLineFromDayForTests(today);
    const { server, base } = await serve();
    try {
      const { ids } = await setup();
      const { anchorDay } = await import("@/lib/observatory/anchors");
      await anchorDay(today);
      const { verifyProofBundle } = await import("../cli/verify-proof");
      type Bundle = Parameters<typeof verifyProofBundle>[0]["bundle"];
      const get = async (id: string) => (await (await fetch(`${base}/api/v1/receipts/${id}/proof`)).json()) as Bundle;
      const jwks = (await (await fetch(`${base}/.well-known/vet402-keys.json`)).json()) as { keys: never[] };
      const dayPayload = await (await fetch(`${base}/api/v1/observatory/anchors/day?day=${today}`)).text();
      const { anchors } = (await (await fetch(`${base}/api/v1/observatory/anchors?days=2`)).json()) as {
        anchors: { day: string; rootHash: string; prevRoot: string | null }[];
      };
      const head = anchors.find((a) => a.day === today)!;
      const a = await get(ids[0]);
      const other = await get(ids[1]);
      const pinnedKeys = (jwks.keys as { kid: string; x: string }[]).map((k) => ({ kid: k.kid, x: k.x, valid_from: null, valid_until: null }));
      const check = (bundle: Bundle, payload = dayPayload) =>
        verifyProofBundle({ purchaseId: ids[0], bundle, servedJwks: jwks, dayPayload: payload, head, pinnedKeys });
      assert.equal(check(a).ok, true, JSON.stringify(check(a).checks));

      // 1 文字変えた受領証（receipt_sha256 はそのまま）。
      const t1 = structuredClone(a);
      t1.receipt.receipt.amount_paid = "1001";
      const r1 = check(t1);
      assert.equal(r1.ok, false);
      assert.deepEqual(r1.checks.filter((c) => !c.pass).map((c) => c.name).sort(), ["day_lines", "merkle_proof", "receipt_sha256", "signature"]);

      // 別の行の証明（受領証は A、証明は B のもの）。
      const t2 = structuredClone(a);
      t2.proof = other.proof;
      const r2 = check(t2);
      assert.equal(r2.ok, false);
      assert.deepEqual(r2.checks.filter((c) => !c.pass).map((c) => c.name), ["merkle_proof"]);

      // 別の行の受領証を A の id として出す。
      assert.equal(verifyProofBundle({ purchaseId: ids[0], bundle: other, servedJwks: jwks, dayPayload, head, pinnedKeys }).ok, false);

      // 日のバイト列を 1 バイト変える。
      const tamperedDay = dayPayload.replace('"settled"', '"settlee"');
      // 置き換えが当たらなければ同じバイト列を渡すだけになり、day_root が落ちる理由を確かめていないことになる。
      assert.notEqual(tamperedDay, dayPayload, "日のバイト列に \"settled\" が無く、書き換えが起きていない");
      const r3 = check(a, tamperedDay);
      assert.deepEqual(r3.checks.filter((c) => !c.pass).map((c) => c.name), ["day_root"]);

      // 同じことを CLI でも: 表の受領証の本文を 1 文字変える（試験の DB には追記だけの trigger を入れていない）。
      const { db, sql } = await import("drizzle-orm").then(async (d) => ({ sql: d.sql, db: (await import("@/lib/db/client")).getDb()! }));
      await db.execute(sql`UPDATE purchase_receipts SET receipt_jcs = replace(receipt_jcs, '"amount_paid":"1000"', '"amount_paid":"1001"') WHERE purchase_id = ${ids[0]}::uuid`);
      const tampered = await cli(ids[0], base);
      assert.equal(tampered.code, 1, tampered.out);
      assert.equal(tampered.out.trim().split("\n").at(-1), "mismatch", tampered.out);
      const untouched = await cli(ids[1], base);
      assert.match(untouched.out.trim().split("\n").at(-1)!, /^ok \(not yet anchored on Base/, untouched.out);
    } finally {
      server.close();
      setMerkleRootLineFromDayForTests(undefined);
    }
  });

  test("行を足す日より前: 日次のバイト列は受領証の行までで変わらず、証明 API は not_covered", async () => {
    const { setMerkleRootLineFromDayForTests } = await import("@/lib/receipts/inclusion-proof");
    const { server, base } = await serve();
    try {
      const { db, ids } = await setup();
      const { anchorDay, anchorPayloadForDay, canonicalDayPayload } = await import("@/lib/observatory/anchors");
      const { anchorPayloadForDay: monthly } = await import("@/lib/observatory/monthly-freeze");
      const { appendPurchaseReceiptLines } = await import("@/lib/receipts/purchase-receipt");
      const { purchaseReceiptShasIssuedOnDay } = await import("@/lib/receipts/purchase-receipt-store");
      setMerkleRootLineFromDayForTests("2099-01-01");
      const { payload } = await canonicalDayPayload(db, today);
      const expected = appendPurchaseReceiptLines(await monthly(db, today, payload), await purchaseReceiptShasIssuedOnDay(db, today));
      assert.equal(await anchorPayloadForDay(db, today, payload), expected, "足す前の式とバイト一致");
      await anchorDay(today);
      // 封印したあとで足す日を前へ動かしても、封印したバイト列に行が無いので証明は出さない（後から root を作らない）。
      setMerkleRootLineFromDayForTests(today);
      const res = await fetch(`${base}/api/v1/receipts/${ids[0]}/proof`);
      assert.equal(res.status, 404);
      assert.equal(((await res.json()) as { error: string }).error, "not_covered");
    } finally {
      server.close();
      setMerkleRootLineFromDayForTests(undefined);
    }
  });

  test("出し直された後でも、写しの receipt_sha256 を渡せば写しそのものの証明が出る（?receipt_sha256=）", async () => {
    const { setMerkleRootLineFromDayForTests } = await import("@/lib/receipts/inclusion-proof");
    setMerkleRootLineFromDayForTests(today);
    const { server, base } = await serve();
    try {
      const { db, sql, ids } = await setup();
      const { issuePurchaseReceipts, listPurchaseReceiptsByPurchase } = await import("@/lib/receipts/purchase-receipt-store");
      const first = await listPurchaseReceiptsByPurchase(db, ids[0]);
      assert.ok(Array.isArray(first));
      const oldSha = first[0].receipt_sha256;
      await db.execute(sql`UPDATE x402_l1_purchases SET status = 'settle_failed' WHERE id = ${ids[0]}::uuid`);
      const again = await issuePurchaseReceipts(db);
      assert.equal(again.issued, 1, "状態が変わったので出し直す");
      const { anchorDay } = await import("@/lib/observatory/anchors");
      await anchorDay(today);
      const cur = (await (await fetch(`${base}/api/v1/receipts/${ids[0]}/proof`)).json()) as { receipt: { receipt_sha256: string; receipt: { supersedes: string } } };
      assert.notEqual(cur.receipt.receipt_sha256, oldSha);
      assert.equal(cur.receipt.receipt.supersedes, oldSha);
      const mine = (await (await fetch(`${base}/api/v1/receipts/${ids[0]}/proof?receipt_sha256=${oldSha}`)).json()) as { receipt: { receipt_sha256: string }; leaf_count: number };
      assert.equal(mine.receipt.receipt_sha256, oldSha, "写しの証明");
      assert.equal(mine.leaf_count, 4);
      assert.equal((await fetch(`${base}/api/v1/receipts/${ids[0]}/proof?receipt_sha256=nothex`)).status, 400);
      assert.equal((await fetch(`${base}/api/v1/receipts/${ids[0]}/proof?receipt_sha256=${"0".repeat(64)}`)).status, 404);
    } finally {
      server.close();
      setMerkleRootLineFromDayForTests(undefined);
    }
  });

  test("受領証の無い購入 id は not_found、形の悪い id は 400", async () => {
    const { server, base } = await serve();
    try {
      await setup();
      const nf = await fetch(`${base}/api/v1/receipts/00000000-0000-4000-8000-000000000000/proof`);
      assert.equal(nf.status, 404);
      const bad = await fetch(`${base}/api/v1/receipts/not-a-uuid/proof`);
      assert.equal(bad.status, 400);
    } finally {
      server.close();
    }
  });
}
