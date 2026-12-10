// ============================================================
// USDC で Pro を 30 日買う口（POST /api/v1/billing/pro/usdc）の試験用の偽物（2026-12-10）。
//
// FakeBaseChain: Base のブロック（2026-11-05 18:00:01Z = 53,556,128 から 1 秒 5 ブロック、それより前は 2 秒 1 ブロック）。
//   EIP-3009 の規則どおりに使う（validAfter < ブロック時刻 < validBefore・nonce は1回だけ）。
//   ブロックを指定した読みは、まだ無いブロックだとエラーになる（公開 RPC の "Requested resource not found" と同じ）。
// MemoryProStore: src/lib/billing/pro-usdc-store.ts と同じ規則を持つメモリの台帳（主キー・CHECK・予約の返却と取り直し・1回だけの付与・
//   nonce の発行と上限・行の口座は nonce の持ち主だけ（外部キー）・チェーンで見つかった払いの記録）。
// facilitatorFor: 偽の CDP facilitator。settle の挙動（決着・不明・失敗・例外）と、チェーンに入ったかを別々に選べる。
// ============================================================
import { createHash } from "node:crypto";
import { getAddress, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { USDC, b64json, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import type { SettleOutcome, VerifyResult } from "@/lib/x402/cdp-facilitator";
import {
  AUTHORIZATION_CANCELED_TOPIC,
  AUTHORIZATION_USED_TOPIC,
  TRANSFER_TOPIC,
  type ProAuthorizationLog,
  type ProChainReader,
  type ProReceipt,
} from "@/lib/billing/pro-usdc-confirm";
import {
  PRO_USDC_PAY_TO,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
  type ProAuthorizationId,
} from "@/lib/billing/pro-usdc-plan";
import { createMemoryPaymentStore, type MemoryPaymentStore } from "@/lib/payments/core/store-memory";
import type { ProGrantResult } from "@/lib/payments/core/store";
import type { ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { authHash } from "@/lib/payments/core/identity";

export const DAY_MS = 86_400_000;
export const PAYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
export const payer = privateKeyToAccount(PAYER_KEY);
export const OTHER_RECEIVER = "0x000000000000000000000000000000000000dEaD";

const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export type SignedAuthorization = {
  payload: BasePaymentPayload;
  from: Hex;
  to: Hex;
  value: string;
  nonce: Hex;
  validAfter: number;
  validBefore: number;
};

/** A uint past Number.MAX_SAFE_INTEGER kept at that value (as the handler reads it: the same bound). */
function secOf(v: number | bigint): number {
  if (typeof v === "number") return v;
  return v > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(v);
}

export async function signAuthorization(input: {
  nonce: Hex;
  /** A bigint signs values past 2^53 (for example uint256 max); the result keeps them at MAX_SAFE_INTEGER. */
  validAfter: number | bigint;
  validBefore: number | bigint;
  value?: string;
  to?: string;
  account?: PrivateKeyAccount;
}): Promise<SignedAuthorization> {
  const account = input.account ?? payer;
  const to = getAddress(input.to ?? PRO_USDC_PAY_TO) as Hex;
  const value = input.value ?? PRO_USDC_PRICE_ATOMIC;
  const authorization = {
    from: account.address,
    to,
    value,
    validAfter: String(input.validAfter),
    validBefore: String(input.validBefore),
    nonce: input.nonce,
  };
  const signature = await account.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as Hex },
    types: TRANSFER_TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to,
      value: BigInt(value),
      validAfter: BigInt(input.validAfter),
      validBefore: BigInt(input.validBefore),
      nonce: input.nonce,
    },
  });
  const accepted = paymentRequirements({ amount: PRO_USDC_PRICE_ATOMIC, payTo: PRO_USDC_PAY_TO });
  return {
    payload: { x402Version: 2, accepted, payload: { signature, authorization } },
    from: account.address,
    to,
    value,
    nonce: input.nonce,
    validAfter: secOf(input.validAfter),
    validBefore: secOf(input.validBefore),
  };
}

/** Letter-case copies of one signed authorization. The signature covers bytes, so every copy verifies. */
export type CaseVariant = "lower" | "checksum_upper_nonce" | "checksum_mixed_nonce";
export const CASE_VARIANTS: CaseVariant[] = ["lower", "checksum_upper_nonce", "checksum_mixed_nonce"];

function mixedCase(hex: string): string {
  return "0x" + hex.slice(2).split("").map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c.toLowerCase())).join("");
}

export function headerFor(auth: SignedAuthorization, variant: CaseVariant = "lower"): string {
  const base = auth.payload.payload as { signature: Hex; authorization: Record<string, string> };
  const from = variant === "lower" ? auth.from.toLowerCase() : getAddress(auth.from);
  const nonce =
    variant === "lower"
      ? auth.nonce.toLowerCase()
      : variant === "checksum_upper_nonce"
        ? "0x" + auth.nonce.slice(2).toUpperCase()
        : mixedCase(auth.nonce);
  return b64json({
    ...auth.payload,
    payload: { signature: base.signature, authorization: { ...base.authorization, from, nonce } },
  });
}

export function idKey(payerAddress: string, nonce: string): string {
  return `${payerAddress.toLowerCase()}|${nonce.toLowerCase()}`;
}

export function authorizationOfPayment(payment: BasePaymentPayload) {
  const a = (payment.payload as { authorization: Record<string, string> }).authorization;
  return {
    from: a.from!,
    to: a.to!,
    value: a.value!,
    nonce: a.nonce!,
    validAfter: Number(a.validAfter),
    validBefore: Number(a.validBefore),
  };
}

// ------------------------------------------------------------
// FakeBaseChain
// ------------------------------------------------------------

/** Base switched to 0.2 s blocks at this block (2026-11-05T18:00:01Z). Measured on mainnet.base.org 2026-12-10. */
export const BASE_SWITCH_BLOCK = 53_556_128n;
export const BASE_SWITCH_SEC = BigInt(Date.UTC(2026, 10, 5, 18, 0, 1) / 1000);

export function baseTimestampOf(n: bigint): bigint {
  if (n >= BASE_SWITCH_BLOCK) return BASE_SWITCH_SEC + (n - BASE_SWITCH_BLOCK) / 5n;
  return BASE_SWITCH_SEC - 2n * (BASE_SWITCH_BLOCK - n);
}

/** The newest block whose timestamp is at or before sec. */
export function baseHeadAt(sec: bigint): bigint {
  if (sec >= BASE_SWITCH_SEC) return BASE_SWITCH_BLOCK + (sec - BASE_SWITCH_SEC) * 5n + 4n;
  return BASE_SWITCH_BLOCK - (BASE_SWITCH_SEC - sec + 1n) / 2n;
}

export type ChainMethod =
  | "latestBlock"
  | "blockTimestamp"
  | "authorizationStateAt"
  | "authorizationLogs"
  | "transactionReceipt"
  | "blockReceipts";

export const CHAIN_METHODS: ChainMethod[] = [
  "latestBlock",
  "blockTimestamp",
  "authorizationStateAt",
  "authorizationLogs",
  "transactionReceipt",
  "blockReceipts",
];

type Execution = {
  kind: "used" | "canceled";
  payer: string;
  nonce: string;
  block: bigint;
  tx: Hex;
  to: string | null;
  value: string;
  /** Position inside a batch transaction. */
  order?: number;
};

function pad32(address: string): Hex {
  return `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}` as Hex;
}

function word(value: string): Hex {
  return `0x${BigInt(value).toString(16).padStart(64, "0")}` as Hex;
}

export function txHashOf(...parts: string[]): Hex {
  return `0x${createHash("sha256").update(parts.join("|")).digest("hex")}` as Hex;
}

export class FakeBaseChain implements ProChainReader {
  readonly counts: Record<ChainMethod, number> = {
    latestBlock: 0,
    blockTimestamp: 0,
    authorizationStateAt: 0,
    authorizationLogs: 0,
    transactionReceipt: 0,
    blockReceipts: 0,
  };
  /** Methods that throw. */
  readonly faults = new Set<ChainMethod>();
  /** Methods that never answer. */
  readonly hangs = new Set<ChainMethod>();
  /** The log index is behind: authorizationLogs answers with nothing. State and receipts still answer. */
  logsMissing = false;
  /** Non-archive node: every past block is answered with the latest authorization state. */
  echoLatestState = false;
  private readonly executions = new Map<string, Execution>();
  private readonly timestampOf: (n: bigint) => bigint;
  private readonly headAt: (sec: bigint) => bigint;

  constructor(
    private readonly nowSec: () => number,
    shape: { timestampOf?: (n: bigint) => bigint; headAt?: (sec: bigint) => bigint } = {},
  ) {
    this.timestampOf = shape.timestampOf ?? baseTimestampOf;
    this.headAt = shape.headAt ?? baseHeadAt;
  }

  totalCalls(): number {
    return Object.values(this.counts).reduce((a, b) => a + b, 0);
  }

  head(): bigint {
    return this.headAt(BigInt(this.nowSec()));
  }

  consumed(payerAddress: string, nonce: string): boolean {
    return this.executions.has(idKey(payerAddress, nonce));
  }

  execution(payerAddress: string, nonce: string): Execution | null {
    return this.executions.get(idKey(payerAddress, nonce)) ?? null;
  }

  /** transferWithAuthorization in the current head block. Refused like USDC: outside the window or nonce used. */
  use(auth: { from: string; to: string; value: string; nonce: string; validAfter: number; validBefore: number }):
    | { ok: true; tx: Hex; block: bigint }
    | { ok: false; reason: string } {
    const key = idKey(auth.from, auth.nonce);
    if (this.executions.has(key)) return { ok: false, reason: "authorization is used or canceled" };
    const block = this.head();
    const ts = this.timestampOf(block);
    if (!(BigInt(auth.validAfter) < ts)) return { ok: false, reason: "authorization is not yet valid" };
    if (!(ts < BigInt(auth.validBefore))) return { ok: false, reason: "authorization is expired" };
    const tx = txHashOf("use", key, auth.to.toLowerCase(), auth.value);
    this.executions.set(key, {
      kind: "used",
      payer: auth.from.toLowerCase(),
      nonce: auth.nonce.toLowerCase(),
      block,
      tx,
      to: auth.to.toLowerCase(),
      value: auth.value,
    });
    return { ok: true, tx, block };
  }

  /**
   * Several transferWithAuthorization calls in one transaction (a batch sent to USDC directly).
   * All or nothing, like one transaction. The receipt carries each pair in call order.
   */
  useBatch(auths: { from: string; to: string; value: string; nonce: string; validAfter: number; validBefore: number }[]):
    | { ok: true; tx: Hex; block: bigint }
    | { ok: false; reason: string } {
    const block = this.head();
    const ts = this.timestampOf(block);
    const keys = auths.map((a) => idKey(a.from, a.nonce));
    if (new Set(keys).size !== keys.length) return { ok: false, reason: "authorization is used or canceled" };
    for (const a of auths) {
      if (this.executions.has(idKey(a.from, a.nonce))) return { ok: false, reason: "authorization is used or canceled" };
      if (!(BigInt(a.validAfter) < ts && ts < BigInt(a.validBefore))) return { ok: false, reason: "authorization is not valid now" };
    }
    const tx = txHashOf("batch", ...keys);
    auths.forEach((a, i) => {
      this.executions.set(keys[i]!, {
        kind: "used",
        payer: a.from.toLowerCase(),
        nonce: a.nonce.toLowerCase(),
        block,
        tx,
        to: a.to.toLowerCase(),
        value: a.value,
        order: i,
      });
    });
    return { ok: true, tx, block };
  }

  /** cancelAuthorization in the current head block (no time condition). */
  cancel(payerAddress: string, nonce: string): { ok: true; tx: Hex; block: bigint } | { ok: false; reason: string } {
    const key = idKey(payerAddress, nonce);
    if (this.executions.has(key)) return { ok: false, reason: "authorization is used or canceled" };
    const block = this.head();
    const tx = txHashOf("cancel", key);
    this.executions.set(key, {
      kind: "canceled",
      payer: payerAddress.toLowerCase(),
      nonce: nonce.toLowerCase(),
      block,
      tx,
      to: null,
      value: "0",
    });
    return { ok: true, tx, block };
  }

  private async call<T>(method: ChainMethod, run: () => T): Promise<T> {
    this.counts[method] += 1;
    await Promise.resolve();
    if (this.hangs.has(method)) return new Promise<T>(() => {});
    if (this.faults.has(method)) throw new Error(`fake ${method} unavailable`);
    return run();
  }

  private requireKnown(n: bigint): void {
    if (n > this.head() || n < 0n) throw new Error("Requested resource not found");
  }

  /** USDC emits AuthorizationUsed and then that authorization's Transfer (checked on Base 2026-12-10). */
  private logsOf(e: Execution): ProReceipt["logs"] {
    if (e.kind === "canceled") {
      return [{ address: USDC, topics: [AUTHORIZATION_CANCELED_TOPIC, pad32(e.payer), e.nonce as Hex], data: "0x" }];
    }
    return [
      { address: USDC, topics: [AUTHORIZATION_USED_TOPIC, pad32(e.payer), e.nonce as Hex], data: "0x" },
      { address: USDC, topics: [TRANSFER_TOPIC, pad32(e.payer), pad32(e.to!)], data: word(e.value) },
    ];
  }

  /** Other transactions in a block: a plain payment to payTo without the authorization, and another nonce. */
  private noise(n: bigint): ProReceipt[] {
    const p = payer.address.toLowerCase();
    return [
      {
        transactionHash: txHashOf("noise-transfer", String(n)),
        status: "success",
        logs: [{ address: USDC, topics: [TRANSFER_TOPIC, pad32(p), pad32(PRO_USDC_PAY_TO)], data: word(PRO_USDC_PRICE_ATOMIC) }],
      },
      {
        transactionHash: txHashOf("noise-other-nonce", String(n)),
        status: "success",
        logs: [
          { address: USDC, topics: [AUTHORIZATION_USED_TOPIC, pad32(p), `0x${"99".repeat(32)}` as Hex], data: "0x" },
          { address: USDC, topics: [TRANSFER_TOPIC, pad32(p), pad32(PRO_USDC_PAY_TO)], data: word(PRO_USDC_PRICE_ATOMIC) },
        ],
      },
    ];
  }

  latestBlock() {
    return this.call("latestBlock", () => {
      const n = this.head();
      return { number: n, timestamp: this.timestampOf(n) };
    });
  }

  blockTimestamp(n: bigint) {
    return this.call("blockTimestamp", () => {
      this.requireKnown(n);
      return this.timestampOf(n);
    });
  }

  authorizationStateAt(payerAddress: Hex, nonce: Hex, n: bigint) {
    return this.call("authorizationStateAt", () => {
      this.requireKnown(n);
      const e = this.executions.get(idKey(payerAddress, nonce));
      if (!e) return false;
      if (this.echoLatestState) return e.block <= this.head();
      return e.block <= n;
    });
  }

  authorizationLogs(input: { payer: Hex; nonce: Hex; fromBlock: bigint; toBlock: bigint }) {
    return this.call("authorizationLogs", (): ProAuthorizationLog[] => {
      if (this.logsMissing) return [];
      const e = this.executions.get(idKey(input.payer, input.nonce));
      if (!e || e.block < input.fromBlock || e.block > input.toBlock || e.block > this.head()) return [];
      return [{ kind: e.kind, tx: e.tx, blockNumber: e.block }];
    });
  }

  /** One receipt per transaction; a batch carries every pair in call order. */
  private receiptsOf(list: Execution[]): ProReceipt[] {
    const byTx = new Map<string, Execution[]>();
    for (const e of list) byTx.set(e.tx, [...(byTx.get(e.tx) ?? []), e]);
    return [...byTx.values()].map((group) => {
      group.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      return { transactionHash: group[0]!.tx, status: "success" as const, logs: group.flatMap((e) => this.logsOf(e)) };
    });
  }

  transactionReceipt(tx: Hex) {
    return this.call("transactionReceipt", () => {
      const list = [...this.executions.values()].filter((e) => e.tx === tx.toLowerCase() && e.block <= this.head());
      return list.length > 0 ? this.receiptsOf(list)[0]! : null;
    });
  }

  blockReceipts(n: bigint) {
    return this.call("blockReceipts", () => {
      this.requireKnown(n);
      const own = this.receiptsOf([...this.executions.values()].filter((e) => e.block === n));
      return [...this.noise(n), ...own];
    });
  }
}

// ------------------------------------------------------------
// Memory harness on payment_authorizations (D1 core)
// ------------------------------------------------------------

export type StoreOp = "loadAccount" | "paymentStore" | "recordOverage";
export type StoreFault = { op: StoreOp; when: "throw_before" | "throw_after"; times?: number };

export type ProAccountRow = {
  id: string;
  plan: string;
  stripeSubscriptionId: string | null;
  proUntil: Date | null;
};

/** @deprecated name kept for ported tests */
export class MemoryProStore {
  readonly accounts = new Map<string, ProAccountRow>();
  readonly reservedBy: string[] = [];
  readonly recordedBy: string[] = [];
  readonly overage = new Map<string, number>();
  readonly extensions = new Map<string, number>();
  readonly faults: StoreFault[] = [];
  readonly payment: MemoryPaymentStore;

  constructor(private readonly pause: () => Promise<void> = async () => {}, now: () => number = Date.now) {
    this.payment = createMemoryPaymentStore({ now });
  }

  addAccount(id: string, plan = "free", stripeSubscriptionId: string | null = null, proUntil: Date | null = null): void {
    this.accounts.set(id, { id, plan, stripeSubscriptionId, proUntil });
    this.payment.accounts.set(id, { plan, proUntil: proUntil?.getTime() ?? null, stripeSubscriptionId });
  }

  /** Case a: no nonce table; kept for tests that called it before signing. */
  issueDirect(_nonce: string, _accountId: string, _apiKeyId: string, _atMs: number): void {}

  private async run<T>(op: StoreOp, write: () => T | Promise<T>): Promise<T> {
    await this.pause();
    const f = this.faults.find((x) => x.op === op && (x.times ?? 1) > 0);
    if (f) f.times = (f.times ?? 1) - 1;
    if (f?.when === "throw_before") throw new Error(`memory ${op} failed`);
    const out = await write();
    await this.pause();
    if (f?.when === "throw_after") throw new Error(`memory ${op} lost its answer`);
    return out;
  }

  deps(chain?: FakeBaseChain): Pick<ProUsdcDeps, "loadAccount" | "paymentStore" | "schemaReady" | "resolver"> {
    return {
      loadAccount: (id: string) =>
        this.run("loadAccount", async () => {
          const a = this.accounts.get(id);
          if (!a) return null;
          const mem = this.payment.accounts.get(id);
          return {
            id: a.id,
            email: "t@example.com",
            plan: mem?.plan ?? a.plan,
            stripeCustomerId: null,
            stripeSubscriptionId: mem?.stripeSubscriptionId ?? a.stripeSubscriptionId,
            proUntil: mem?.proUntil ? new Date(mem.proUntil) : a.proUntil,
          };
        }),
      paymentStore: () => this.run("paymentStore", async () => this.payment),
      schemaReady: async () => true,
      resolver: chain ? createProUsdcChainResolver(chain) : null,
    };
  }
}

// ------------------------------------------------------------
// Facilitator
// ------------------------------------------------------------

/**
 * settled: runs on chain, answers settled. unknown_executed / unknown_lost: answers unknown, ran or not.
 * failed: does not run, answers failed. throws_executed / throws_lost: the call throws, ran or not.
 * slow_settled: runs on chain after `slowMs`, answers settled.
 */
export type SettleMode =
  | "settled"
  | "unknown_executed"
  | "unknown_lost"
  | "failed"
  | "throws_executed"
  | "throws_lost"
  | "slow_settled";

export type SettleCall = { key: string; request: number };

export function facilitatorFor(
  chain: FakeBaseChain,
  options: { mode: SettleMode | (() => SettleMode); calls: SettleCall[]; request: number; slowMs?: number },
): Pick<ProUsdcDeps, "verifyPayment" | "settlePayment"> & { cdpConfigured?: () => boolean } {
  const modeOf = typeof options.mode === "function" ? options.mode : () => options.mode as SettleMode;
  return {
    cdpConfigured: () => true,
    verifyPayment: (async (payment: BasePaymentPayload) => {
      const a = authorizationOfPayment(payment);
      if (chain.consumed(a.from, a.nonce)) {
        return { isValid: false, invalidReason: "invalid_exact_evm_payload_authorization_nonce" } as VerifyResult;
      }
      return { isValid: true, payer: a.from } as VerifyResult;
    }) as ProUsdcDeps["verifyPayment"] & {},
    settlePayment: (async (payment: BasePaymentPayload): Promise<SettleOutcome> => {
      const a = authorizationOfPayment(payment);
      options.calls.push({ key: idKey(a.from, a.nonce), request: options.request });
      const mode = modeOf();
      if (mode === "slow_settled") await new Promise((r) => setTimeout(r, options.slowMs ?? 30));
      const runs = mode === "settled" || mode === "unknown_executed" || mode === "throws_executed" || mode === "slow_settled";
      const used = runs ? chain.use(a) : null;
      if (mode === "throws_executed" || mode === "throws_lost") throw new Error("facilitator connection reset");
      if (mode === "unknown_executed" || mode === "unknown_lost") return { kind: "unknown", detail: "timeout" };
      if (mode === "failed" || !used || !used.ok) {
        return {
          kind: "failed",
          result: { success: false, errorReason: used && !used.ok ? used.reason : "insufficient_funds", network: "eip155:8453" },
        } as SettleOutcome;
      }
      return {
        kind: "settled",
        result: { success: true, transaction: used.tx, network: "eip155:8453", payer: a.from },
      } as SettleOutcome;
    }) as ProUsdcDeps["settlePayment"] & {},
  };
}

/** Deterministic small delays so concurrent requests interleave differently per seed. */
export function seededPause(seed: number): () => Promise<void> {
  let x = seed >>> 0 || 1;
  return async () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const turns = (x >>> 0) % 3;
    for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
  };
}
