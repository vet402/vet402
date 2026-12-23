// ============================================================
// §7.2 Solana 決済索引 — 途中まで進める（2026-12-23）。
//
// 本番で起きていたこと: 新しい署名が 1,000 件を超える受取先（12Ec2c…）は、毎回の予算で
// 処理し切れず、旧版は「予算切れでは checkpoint を進めない＋走査ごと打ち切る」だった。
// その受取先は updated_at も進まないので未索引の先頭に居座り、後ろの受取先も永久に回らない
// （2026-12-23 時点で本番の Solana 索引の記帳は 0 件・12Ec2c の checkpoint 行は無い）。
//
// ここで示す性質:
//   (a) 途中で切れても、処理済みの署名は二度記帳しない
//   (b) 処理していない署名は飛ばさない（ページ上限を超えた古い履歴も捨てない）
//   (c) 何回かに分けて読んでも、1 回で全部読んだときと記帳の集合が同じ（乱数の差分試験）
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SOLANA_CHECKPOINT_SCOPE_PREFIX,
  SOLANA_MAX_PAGES_PER_PAYEE,
  SOLANA_MAX_SIGNATURES_PER_PAYEE,
  formatSolanaCursor,
  parseSolanaCursor,
  runSolanaIndex,
  type SolanaCheckpoint,
  type SolanaIndexDeps,
  type SolanaRpc,
  type SolanaSignatureInfo,
} from "@/lib/settlements/index-solana";

const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PAGE_CAP = SOLANA_MAX_PAGES_PER_PAYEE * SOLANA_MAX_SIGNATURES_PER_PAYEE;

/** 決定的な乱数（mulberry32）。失敗したら seed で再現できる。 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Tx = SolanaSignatureInfo & { payee: string; kind: "usdc" | "other" };

/**
 * 受取先ごとの履歴（古い順に積む）を持つ偽の鎖。getSignaturesForAddress は本物と同じく
 * 新しい順で、before / until はどちらも端を含まない。同じ slot に複数の取引も載る。
 */
class FakeChain {
  readonly txs = new Map<string, Tx[]>(); // payee → 古い順
  private slot = 1000;
  private n = 0;
  failParsed = new Set<string>();
  /** この署名だけ getParsedTransaction が null を返す（索引遅れの再現）。 */
  nullParsed = new Set<string>();
  readonly sigCalls: Array<{ address: string; before?: string; until?: string }> = [];

  push(payee: string, opts: { err?: boolean; kind?: "usdc" | "other"; sameSlot?: boolean } = {}) {
    if (!opts.sameSlot) this.slot += 1;
    const tx: Tx = {
      signature: `${payee}-s${String(++this.n).padStart(6, "0")}`,
      slot: this.slot,
      err: opts.err ? { InstructionError: [0, "x"] } : null,
      payee,
      kind: opts.kind ?? "usdc",
    };
    const list = this.txs.get(payee) ?? [];
    list.push(tx);
    this.txs.set(payee, list);
    return tx;
  }

  /** 1 回で全部読んだときに記帳されるべき署名（成功・USDC の受取）。 */
  expected(payee?: string): Set<string> {
    const out = new Set<string>();
    for (const [p, list] of this.txs) {
      if (payee && p !== payee) continue;
      for (const t of list) if (!t.err && t.kind === "usdc") out.add(t.signature);
    }
    return out;
  }

  rpc(): SolanaRpc {
    return {
      getSignaturesForAddress: async (address, opts) => {
        this.sigCalls.push({ address, before: opts.before, until: opts.until });
        let list = [...(this.txs.get(address) ?? [])].reverse(); // 新しい順
        if (opts.before) {
          const i = list.findIndex((s) => s.signature === opts.before);
          list = i >= 0 ? list.slice(i + 1) : [];
        }
        if (opts.until) {
          const i = list.findIndex((s) => s.signature === opts.until);
          if (i >= 0) list = list.slice(0, i);
        }
        return list.slice(0, opts.limit).map(({ signature, slot, err }) => ({ signature, slot, err }));
      },
      getParsedTransaction: async (signature) => {
        if (this.failParsed.has(signature)) {
          this.failParsed.delete(signature);
          throw new Error(`429 on ${signature}`);
        }
        if (this.nullParsed.has(signature)) return null;
        for (const [payee, list] of this.txs) {
          const t = list.find((x) => x.signature === signature);
          if (!t) continue;
          const mint = t.kind === "usdc" ? MINT : "So11111111111111111111111111111111111111112";
          return {
            blockTime: 1_700_000_000 + t.slot,
            meta: {
              preTokenBalances: [{ accountIndex: 1, mint, owner: payee, uiTokenAmount: { amount: "0" } }],
              postTokenBalances: [{ accountIndex: 1, mint, owner: payee, uiTokenAmount: { amount: "7" } }],
            },
          };
        }
        return null;
      },
    };
  }
}

function memoryStore(payees: string[]) {
  const checkpoints = new Map<string, SolanaCheckpoint & { updatedAt: number }>();
  const persisted: string[] = [];
  let clock = 0;
  const deps = (rpc: SolanaRpc): SolanaIndexDeps => ({
    rpc,
    signatureAddressFor: (p) => p,
    async listPayees() {
      return payees.map((payTo) => {
        const c = checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}${payTo}`);
        return { payTo, checkpointUpdatedAt: c ? new Date(c.updatedAt) : null };
      });
    },
    async getCheckpoint(scope) {
      const c = checkpoints.get(scope);
      return c ? { lastSlot: c.lastSlot, lastSignature: c.lastSignature } : null;
    },
    async setCheckpoint(scope, cp) {
      // 本番の setIndexerCheckpoint と同じ: slot は GREATEST、カーソルは COALESCE（null で消さない）
      const prev = checkpoints.get(scope);
      checkpoints.set(scope, {
        lastSlot: prev && prev.lastSlot > cp.lastSlot ? prev.lastSlot : cp.lastSlot,
        lastSignature: cp.lastSignature ?? prev?.lastSignature ?? null,
        updatedAt: ++clock,
      });
    },
    async persist(input) {
      persisted.push(input.signature);
      return "inserted";
    },
  });
  return { deps, checkpoints, persisted };
}

function persistCountByPayee(persisted: string[], payees: string[]): Map<string, number> {
  const counts = new Map(payees.map((p) => [p, 0]));
  for (const sig of persisted) {
    for (const p of payees) {
      if (sig.startsWith(`${p}-`)) counts.set(p, (counts.get(p) ?? 0) + 1);
    }
  }
  return counts;
}

function payeeForSignature(chain: FakeChain, signature: string): string | undefined {
  for (const [payee, list] of chain.txs) {
    if (list.some((t) => t.signature === signature)) return payee;
  }
  return undefined;
}

function assertNoDuplicates(persisted: string[]) {
  const counts = new Map<string, number>();
  for (const s of persisted) counts.set(s, (counts.get(s) ?? 0) + 1);
  const dup = [...counts].filter(([, n]) => n > 1);
  assert.deepEqual(dup, [], "(a) 同じ署名を二度記帳しない");
}

test("カーソル: 旧形式（署名 1 つ・null）は床のまま読め、窓は往復で戻る", () => {
  assert.deepEqual(parseSolanaCursor(null), { floor: null, window: null });
  assert.deepEqual(parseSolanaCursor("5abc"), { floor: "5abc", window: null });
  const win = { top: "T", topSlot: 123n, resume: "R" };
  assert.deepEqual(parseSolanaCursor(formatSolanaCursor("F", win)), { floor: "F", window: win });
  assert.deepEqual(parseSolanaCursor(formatSolanaCursor(null, win)), { floor: null, window: win });
  assert.equal(formatSolanaCursor("F", null), "F");
  assert.equal(formatSolanaCursor("F", { top: "T", topSlot: 1n, resume: null }), "F", "未処理の窓は保存しない");
  assert.throws(() => parseSolanaCursor("v2|F|R"), /malformed/);
});

test("署名が 1,000 件を超える受取先: 上限で窓を残して後ろの受取先も回し、次回その続きから古い履歴まで読む", async () => {
  const chain = new FakeChain();
  for (let i = 0; i < PAGE_CAP + 137; i++) chain.push("A");
  chain.push("B");
  chain.push("C");
  const store = memoryStore(["A", "B", "C"]);

  const r1 = await runSolanaIndex(store.deps(chain.rpc()));
  assert.equal(r1.partialPayees, 1);
  assert.equal(store.persisted.filter((s) => s.startsWith("A-")).length, PAGE_CAP, "1 回目は上限まで");
  assert.ok(store.persisted.includes("B-s" + String(PAGE_CAP + 138).padStart(6, "0")), "後ろの受取先 B も同じ回で回る");
  assert.ok(store.persisted.some((s) => s.startsWith("C-")), "C も回る");
  const cpA = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}A`)!.lastSignature);
  assert.ok(cpA.window, "A は窓を残す");

  const r2 = await runSolanaIndex(store.deps(chain.rpc()));
  assert.equal(r2.partialPayees, 0);
  assertNoDuplicates(store.persisted);
  assert.deepEqual(new Set(store.persisted), chain.expected(), "(b) 上限より古い 137 件も捨てない");
  const doneA = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}A`)!.lastSignature);
  assert.equal(doneA.window, null);
  assert.equal(doneA.floor, chain.txs.get("A")!.at(-1)!.signature);
});

test("本番の詰まりの再現: 予算で毎回切れる重い受取先がいても、ほかの受取先は数回で全部索引される", async () => {
  const chain = new FakeChain();
  for (let i = 0; i < 3000; i++) chain.push("12Ec2c");
  const others = Array.from({ length: 6 }, (_, i) => `P${i}`);
  for (const p of others) for (let i = 0; i < 3; i++) chain.push(p);
  const store = memoryStore(["12Ec2c", ...others]);
  let prevHeavy = 0;
  for (let run = 0; run < 4; run++) {
    let t = 0;
    // 1 回の予算で 1 受取先あたり数百件しか処理できない
    await runSolanaIndex(store.deps(chain.rpc()), { budgetMs: 400, now: () => (t += 1) });
    const heavyNow = store.persisted.filter((s) => s.startsWith("12Ec2c-")).length;
    assert.ok(heavyNow > prevHeavy, `run ${run + 1}: 重い受取先もその回だけ前へ (${prevHeavy} → ${heavyNow})`);
    prevHeavy = heavyNow;
  }
  for (const p of others) {
    assert.deepEqual(
      new Set(store.persisted.filter((s) => s.startsWith(`${p}-`))),
      chain.expected(p),
      `${p} は重い受取先に塞がれない`,
    );
  }
  assertNoDuplicates(store.persisted);
  const heavy = store.persisted.filter((s) => s.startsWith("12Ec2c-")).length;
  assert.ok(heavy > 400, `重い受取先も回ごとに前へ進む (${heavy})`);
});

test("未知の before で空ページになると窓が閉じて床が top になる（Known limit）", async () => {
  const chain = new FakeChain();
  const t1 = chain.push("P");
  const t2 = chain.push("P");
  const t3 = chain.push("P");
  const store = memoryStore(["P"]);
  const bogus = { top: t3.signature, topSlot: BigInt(t3.slot), resume: "unknown-before-not-in-chain" };
  await store.deps(chain.rpc()).setCheckpoint(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`, {
    lastSlot: BigInt(t1.slot),
    lastSignature: formatSolanaCursor(t1.signature, bogus),
  });
  await runSolanaIndex(store.deps(chain.rpc()));
  const cp = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.lastSignature);
  assert.equal(cp.window, null);
  assert.equal(cp.floor, t3.signature, "空ページ 1 回で resume 手前が床の上として扱われる");
});

test("3 受取先で null と throw が混在しても、詰まった受取先以外は同じ回で記帳が進む", async () => {
  const chain = new FakeChain();
  const stuck = chain.push("Q0");
  chain.nullParsed.add(stuck.signature);
  for (let i = 0; i < 4; i++) chain.push("Q1");
  const throwSig = chain.push("Q2");
  chain.failParsed.add(throwSig.signature);
  chain.push("Q2");
  const store = memoryStore(["Q0", "Q1", "Q2"]);
  store.checkpoints.set(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}Q0`, { lastSlot: 0n, lastSignature: null, updatedAt: 1 });
  store.checkpoints.set(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}Q1`, { lastSlot: 0n, lastSignature: null, updatedAt: 2 });
  store.checkpoints.set(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}Q2`, { lastSlot: 0n, lastSignature: null, updatedAt: 3 });
  await runSolanaIndex(store.deps(chain.rpc()), { budgetMs: 50_000 });
  assert.equal(store.persisted.filter((s) => s.startsWith("Q1-")).length, 4, "Q0 が先頭で null でも同じ回で Q1 は全部記帳");
  const q2Readable = store.persisted.filter((s) => s.startsWith("Q2-") && s !== throwSig.signature);
  assert.equal(q2Readable.length, 1, "Q0 が先頭で詰まっても同じ回で Q2 の読める署名は記帳");
  assert.equal(store.persisted.filter((s) => s.startsWith("Q0-")).length, 0, "null の Q0 は記帳しない");
});

test("取引の読み取りが途中で落ちても、落ちる前に処理した署名までは保存し、落ちた署名は次回読む", async () => {
  const chain = new FakeChain();
  const txs = Array.from({ length: 60 }, () => chain.push("P"));
  const failing = txs[20].signature; // 新しい順で 40 番目
  chain.failParsed.add(failing);
  const store = memoryStore(["P"]);
  const r1 = await runSolanaIndex(store.deps(chain.rpc()));
  assert.equal(r1.errors, 1);
  assert.equal(store.persisted.length, 39, "落ちた署名より新しい 39 件は記帳済み");
  const cp = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.lastSignature);
  assert.equal(cp.window?.resume, txs[21].signature, "resume は落ちる直前に処理した署名");

  await runSolanaIndex(store.deps(chain.rpc()));
  assertNoDuplicates(store.persisted);
  assert.deepEqual(new Set(store.persisted), chain.expected());
  assert.ok(store.persisted.includes(failing), "落ちた署名は次回読まれる");
});

test("窓を閉じる間に積まれた新しい署名も、同じ回か次の回で読む", async () => {
  const chain = new FakeChain();
  for (let i = 0; i < 40; i++) chain.push("P");
  const store = memoryStore(["P"]);
  let t = 0;
  await runSolanaIndex(store.deps(chain.rpc()), { budgetMs: 20, now: () => (t += 1) });
  assert.ok(store.persisted.length > 0 && store.persisted.length < 40);
  for (let i = 0; i < 7; i++) chain.push("P"); // 窓より上に新着
  await runSolanaIndex(store.deps(chain.rpc()));
  assertNoDuplicates(store.persisted);
  assert.deepEqual(new Set(store.persisted), chain.expected());
});

test("差分試験 (c): 乱数の履歴・新着・予算・RPC の失敗で分けて読んでも、1 回で全部読んだ集合と同じ（200 通り）", async () => {
  for (let seed = 1; seed <= 200; seed++) {
    const r = rng(seed);
    const payees = Array.from({ length: 3 + Math.floor(r() * 3) }, (_, i) => `Q${i}`);
    const chain = new FakeChain();
    const grow = (n: number) => {
      for (let i = 0; i < n; i++) {
        const p = payees[Math.floor(r() * payees.length)];
        chain.push(p, { err: r() < 0.1, kind: r() < 0.15 ? "other" : "usdc", sameSlot: r() < 0.2 });
      }
    };
    grow(Math.floor(r() * 400));

    // 基準: 同じ最終の鎖を、予算も失敗も無しに 1 回で読む（上限 1,000 件以内なので 1 回で読み切れる）
    const split = memoryStore(payees);
    let runs = 0;
    let caughtUp = false;
    while (runs < 400) {
      runs++;
      if (r() < 0.3) grow(Math.floor(r() * 30));
      if (r() < 0.15) {
        const all = [...chain.txs.values()].flat();
        if (all.length) chain.failParsed.add(all[Math.floor(r() * all.length)].signature);
      }
      if (r() < 0.15) {
        const all = [...chain.txs.values()].flat();
        if (all.length) chain.nullParsed.add(all[Math.floor(r() * all.length)].signature);
      }
      const hadRpcIssues = chain.failParsed.size > 0 || chain.nullParsed.size > 0;
      const stuckPayees = new Set<string>();
      for (const sig of [...chain.failParsed, ...chain.nullParsed]) {
        const p = payeeForSignature(chain, sig);
        if (p) stuckPayees.add(p);
      }
      const beforeCounts = persistCountByPayee(split.persisted, payees);
      let t = 0;
      const budget = 5 + Math.floor(r() * 150);
      const s = await runSolanaIndex(split.deps(chain.rpc()), { budgetMs: budget, now: () => (t += 1) });
      if (hadRpcIssues && !s.budgetExhausted) {
        const afterCounts = persistCountByPayee(split.persisted, payees);
        for (const p of payees) {
          if (stuckPayees.has(p)) continue;
          if ((beforeCounts.get(p) ?? 0) >= chain.expected(p).size) continue;
          assert.ok(
            (afterCounts.get(p) ?? 0) > (beforeCounts.get(p) ?? 0),
            `seed=${seed} run=${runs}: RPC 不調があっても ${p} は記帳が進む`,
          );
        }
      }
      // 新着を止めたあと、予算切れも失敗も無い回が 1 回あれば追いついた
      if (
        runs > 20 &&
        s.errors === 0 &&
        !s.budgetExhausted &&
        s.partialPayees === 0 &&
        chain.failParsed.size === 0 &&
        chain.nullParsed.size === 0
      ) {
        caughtUp = true;
        break;
      }
      if (runs >= 20) {
        chain.failParsed.clear();
        chain.nullParsed.clear();
      }
    }
    assert.ok(caughtUp, `seed=${seed}: 追いつく`);

    const once = memoryStore(payees);
    const s1 = await runSolanaIndex(once.deps(chain.rpc()), { budgetMs: Number.MAX_SAFE_INTEGER });
    assert.equal(s1.partialPayees, 0, `seed=${seed}: 基準は 1 回で読み切る`);

    assertNoDuplicates(split.persisted);
    assertNoDuplicates(once.persisted);
    assert.deepEqual(new Set(split.persisted), new Set(once.persisted), `seed=${seed}: (c) 分けても 1 回でも同じ集合`);
    assert.deepEqual(new Set(once.persisted), chain.expected(), `seed=${seed}: (b) 基準も取りこぼさない`);
  }
});
