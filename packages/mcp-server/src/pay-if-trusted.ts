/**
 * `pay_if_trusted` — the same gate as `payOrRefuse`, exposed as an MCP tool (new in this
 * window). (English header for judges. The Japanese block below is the same content in our
 * working language. Canon: `docs/ethonline-2026/WINDOW_PLAN.md` §2 #2, §4 item 21, §14 /
 * §14.1 / §14.3. Contract tests: `packages/mcp-server/test/pay-if-trusted.test.mjs`, G21a-c.)
 *
 * **One thing separates it from the existing read-only `check_resource_decision`** (shipped
 * 2026-09-02): that one returns a verdict and leaves the paying to the caller. This one
 * **holds the signer** — if the verdict is not ALLOW, the payment module is **not even
 * evaluated**.
 *
 * The order of judgement. It stops at the first failure:
 *   1. Caller errors (a resourceId that is not 64 hex characters, no injected fetch) throw. No
 *      decision is fetched.
 *   1.8 With a resource URL, canonicalize it on the server first (`GET /resolve?q=<url>&method=`,
 *      2026-09-29 audit round 7): a listed URL's own resource_id replaces the one passed in; an
 *      unreadable /resolve refuses.
 *   2. `GET /resources/{id}/decision?role=payer&url=<resource>`. Unreadable refuses — silence is not ALLOW.
 *      A 404 not-found (not in the catalogue, §3.1) is the exception: if a resource URL that
 *      returns a 402 was supplied, /resolve found no listing for it and the 404 says
 *      `host_known: false` (no live listing on that exact host), pass it through to step 5 and let
 *      the SDK judge on the 402's payTo, the payee score and the declared floors (I23, 2026-09-06).
 *      `host_known: true` with one seller refuses (`resource_unresolved_host_known`); with two or
 *      more sellers it is `resource_unresolved` and goes the same way as uncatalogued unless
 *      `onUnresolved: "refuse"`. Any other 404 refuses.
 *   3. Degraded refuses. A recommendation other than ALLOW refuses. **The server's own reason
 *      codes are passed straight through.** (An uncatalogued resource has no decision body, so
 *      this step is skipped; a BLOCK or degraded payee score is held by step 3' of the SDK.)
 *   4. Even on ALLOW, refuse when there is no payment target — payee, resource or amount.
 *   5. Only when all of the above pass: **dynamically import** the SDK and call `payOrRefuse`.
 *
 * **Why hand the paying to `payOrRefuse` instead of writing it here.** Fetching the 402
 * challenge, matching payTo, the money gate, the EIP-3009 signature, the re-send to the seller,
 * the receipt in the response headers and the attestation are one set, corrected against the
 * production implementation on 2026-09-05 (WINDOW_PLAN §14 / §14.2). Copied into the MCP layer,
 * the next hole production closes would leave **this copy alone stale** — the exact failure
 * §14.2 recorded as the thing most learned that day. So we call it rather than copy it.
 *
 * **Why the decision is fetched twice** (once here, once inside `payOrRefuse`). An MCP tool must
 * be able to return, machine-readably, which reason code kept the server from saying ALLOW —
 * even before it knows any payment target at all (G21a and G21c call it in exactly that shape).
 * The gate that actually guards the signer, meanwhile, is inside `payOrRefuse`. Drop either one
 * and the other gets weaker, so we fetch twice. A GET has no side effect.
 */
/**
 * `pay_if_trusted` — `payOrRefuse` と同じ関門を MCP ツールとして出す（会期中の新規）。
 *
 * 正典: `docs/ethonline-2026/WINDOW_PLAN.md` §2 #2・§4 の 21・§14/§14.1/§14.3。
 * 契約テスト: `packages/mcp-server/test/pay-if-trusted.test.mjs`（G21a/b/c）。
 *
 * **既存の `check_resource_decision`（2026-09-02 出荷・読むだけ）との違い**は1つだけ。
 * あちらは判定を返し、払うかどうかは呼び手が決める。こちらは **signer を握る**——
 * 判定が ALLOW でなければ、支払いモジュールは**評価すらされない**。
 *
 * 判定の流れ（5行）:
 *   1. 呼び出し側の誤り（64桁hex でない resourceId、fetch 未注入）は throw。判定も引かない
 *   1.8 `resource` があれば先に `/resolve?q=<url>&method=` でサーバの正規化を通す（2026-09-29 監査 7 周目）。
 *      掲載に結べればその resource_id を使う。/resolve が読めなければ拒否
 *   2. `GET /resources/{id}/decision?role=payer&url=<resource>` を引く。読めない → 拒否（沈黙は ALLOW ではない）
 *      **404 not_found（カタログ外・§3.1）は例外**: `resource` があり、/resolve が掲載に結べず、404 が
 *      `host_known: false`（同じホストに掲載中の出品なし）と言ったときは 5 へ通し、SDK が 402 の payTo ＋
 *      受取人スコア ＋ 宣言された床で判定する（I23・2026-09-06）。`host_known: true` で受取人 1 人は拒否
 *      （resource_unresolved_host_known）、2 人以上（共有ホスト）は resource_unresolved＝既定はカタログ外と同じ
 *      （`onUnresolved: "refuse"` なら拒否）。それ以外の 404 は拒否
 *   3. `degraded` → 拒否。`recommendation !== "ALLOW"` → 拒否。**理由はサーバの reason_codes をそのまま通す**
 *      （カタログ外は判定本文が無いのでこの段を飛ばす。受取人スコアの BLOCK / degraded は SDK の 3' 段が持つ）
 *   4. ALLOW でも支払い先（payee / resource / amountUsd）が無ければ拒否（`payment_target_unknown`）
 *   5. ここまで全部通ったときだけ `@vet402/sdk` を**動的 import** し、`payOrRefuse` に渡す
 *
 * **なぜ支払いを自分で書かずに `payOrRefuse` に渡すか。** 402 チャレンジの取得・payTo 照合・
 * マネーゲート・EIP-3009 の署名・売り手への再送・応答ヘッダのレシート・attest は、
 * 2026-09-05 に本番実装と突き合わせて是正された一式である（WINDOW_PLAN §14/§14.2）。
 * MCP 側に写せば、次に本番が穴を塞いだとき**こちらだけ古いまま**になる——
 * §14.2 が「今日いちばん学んだこと」として記録した失敗そのもの。だから写さずに呼ぶ。
 *
 * **なぜ判定を2回引くのか**（ここと `payOrRefuse` の中で1回ずつ）。MCP ツールは、
 * 支払い先を1つも知らない段階でも「サーバがどの reason_code で ALLOW を出さなかったか」を
 * 機械可読で返せなければならない（G21a/G21c はまさにその形で呼ぶ）。一方 signer を
 * 実際に守っている関門は `payOrRefuse` の中にある。どちらを削っても片方が弱くなるので、
 * 2回引く。GET は副作用を持たない。
 */
import { DEFAULT_API_URL, decisionQueryString, type CallerPolicy } from "./api-client.js";
import { refusalReasonCodes } from "./decision.js";
import { KEYLESS_DAILY_LIMIT_HINT, PRO_KEYLESS_LIMIT_HINT } from "./pro-keyless-hint.js";
import { MCP_USER_AGENT } from "./version.js";
import { authorizationResourceKey, normalizeResourceUrlForAuth } from "./authorization-resource-key.js";
import { answerKind, MAX_CONTENT_BYTES, moneySummary, WALLET_ERROR_SUMMARY, READ_LIMIT_MS, readPaidContent, type PaidContent, type ToolPaymentState } from "./paid-content.js";
import { applyEarlierPayment } from "./earlier-payment.js";
import { JOURNAL_UNWRITABLE, paymentJournalNote } from "./payment-journal.js";
import { watchSignatures } from "./signature-watch.js";
import {
  SOLANA_LIVE_AUTH_SECONDS,
  clearLiveAuthorization,
  clearPendingAuthorization,
  hasLiveAuthorization,
  liveAuthorization,
  markPendingAuthorization,
  rememberLiveAuthorization,
} from "./pending-payment.js";
import { createMcpBoundedFetch } from "./mcp-bounded-fetch.js";
// 型だけ。値の import は ALLOW ブランチ内の動的 import に限る（第3層）。`import type` は
// tsc が消すので、dist の拒否経路に `@vet402/sdk` への静的な参照は残らない。
import type {
  PayDecisionRecord,
  PayEvidencePolicy,
  PayPolicy,
  PayRefuseReason,
  SpendLedger,
  SpendLedgerCallStart,
  SvmPayerAccount,
} from "@vet402/sdk";
import { balanceShortfallSummary, spendSummaryExtras } from "./spend-ledger-notes.js";
import type { MaxPerTxUsdResolution } from "./ceiling.js";

/** Solana の base58 アドレス。SDK の `payOrRefuse` がレールを決めるのと同じ形（0x でなければこれ）。 */
export const SOLANA_PAYEE_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const BASE_MAINNET_NETWORK = "eip155:8453";
export const SOLANA_MAINNET_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

/** vet402 allows the seller, and the per-payment ceiling is the only thing that refused. */
export function refusedOnlyByCeiling(result: PayIfTrustedResult): boolean {
  const m = result.measurement;
  return (
    result.refuse_reasons.includes("price_above_ceiling") &&
    m.recommendation === "ALLOW" &&
    m.degraded !== true &&
    (m.caller_policy?.reason_codes ?? []).every((word) => word === "price_above_ceiling")
  );
}

/**
 * この橋が**自分で足す**拒否語。型 {@link RefuseReason} はここから導く——`refuse(...)` の引数は
 * 裸の `string[]` ではないので、この配列に無い語をリテラルで書けばコンパイルで止まる
 * （SDK の `PAY_REFUSE_REASONS` / `PayRefuseReason` と同じ方針・2026-09-07）。
 * SDK と共有する 3 語は綴りも同じ（下の型検査が保証する）。残り 2 語はこの橋にしか無い:
 *  - `graph_key_not_configured` … The Graph を読むと宣言したのに GRAPH_API_KEY が無い（§1.5）
 *  - `payment_target_unknown` … ALLOW だが resource / payee / amountUsd が無いので払えない（§4）
 *  - `resource_unresolved_host_known` … 払う URL がサーバの正規化で掲載に結べないのに、そのホストには掲載がある
 *    （表記違いの掲載かもしれない。カタログ外の売り手として払わない・2026-09-29 監査 7 周目）
 *  - `resource_unresolved` … 共有ホスト（受取人 2 人以上）の未掲載の URL で、呼び手が `onUnresolved: "refuse"` を選んだ
 *  - `resource_id_mismatch` … 払う URL は掲載に無いのに、渡された resourceId は別の掲載の判定を返した
 * サーバ由来の語（decision の `reason_codes`・`rate_limited` 等のエラー語・`caller_policy` の語）は
 * この配列に**載せない**。狭めれば語が落ちるので {@link ServerReasonCode} として透過する。
 */
export const REFUSE_REASONS = [
  "evidence_unavailable",
  "subgraph_evidence_unavailable",
  "graph_key_not_configured",
  "payee_recommendation_not_allow",
  "payment_target_unknown",
  "resource_unresolved_host_known",
  "resource_unresolved",
  "resource_id_mismatch",
] as const;

export type RefuseReason = (typeof REFUSE_REASONS)[number];

/** SDK と共有する語は SDK の型に載っていること。綴りが逸れたらここで tsc が止まる（実行時コードは出ない）。 */
type AssertSubset<A extends B, B> = A;
type _SharedWordsAreSdkWords = AssertSubset<
  Exclude<RefuseReason, "graph_key_not_configured" | "payment_target_unknown" | "resource_unresolved_host_known" | "resource_unresolved" | "resource_id_mismatch">,
  PayRefuseReason
>;

/**
 * サーバから**そのまま透過する**語。`refuse(...)` が受けるのは `RefuseReason` かこの型だけ。
 * この型の値を作れるのは {@link serverReasonCodes} だけ。
 */
type ServerReasonCode = string & { readonly __origin: "server" };

/** サーバの語に「透過してよい」印を付ける唯一の場所。語は 1 つも変えない・落とさない。 */
function serverReasonCodes(words: string[]): ServerReasonCode[] {
  return words as ServerReasonCode[];
}

/**
 * 署名者。**ALLOW ブランチに入るまで、この値のプロパティには一度も触らない。**
 * `typeof signer.signTypedData === "function"` と書いた瞬間に拒否経路から
 * signer へのプロパティ参照が発生し、「到達できない」が嘘になる（第1層）。
 */
export type PayIfTrustedSigner = {
  address: string;
  signTypedData: (typedData: {
    domain: Record<string, unknown>;
    types: Record<string, { name: string; type: string }[]>;
    primaryType: string;
    message: Record<string, unknown>;
  }) => Promise<string>;
};

/**
 * Solana の署名者（SDK の `SvmPayerAccount` と同じ形）。EVM の {@link PayIfTrustedSigner} と同じく、
 * **ALLOW ブランチに入るまでこの値のプロパティには触らない。**
 */
export type PayIfTrustedSvmSigner = SvmPayerAccount;

export type PayIfTrustedInput = {
  /** `sha256("<METHOD> <正規化URL>")`。`GET /api/v1/resolve?q=<url>` が返す。 */
  resourceId: string;
  /** 0x の payee に払う署名者（EIP-3009）。 */
  signer: PayIfTrustedSigner;
  /**
   * base58 の payee（Solana）に払う署名者。payee が base58 のときだけ使い、`signer` には触らない。
   * `index.ts` が環境変数 `VOUCH_SOLANA_PAYER_SECRET_KEY` から作る（ツール入力には載せない）。
   */
  svmSigner?: PayIfTrustedSvmSigner;
  /** Solana の blockhash を引く RPC。`index.ts` が `SOLANA_RPC_URL` から渡す。 */
  solanaRpcUrl?: string;
  /**
   * 使う fetch。**必須**——グローバル fetch を黙って掴むと、拒否経路が本当に
   * どこへも出ていないことを呼び手が検算できない。
   */
  fetch: typeof fetch;
  /** 402 を返す資源の URL。無ければ ALLOW でも払わない。 */
  resource?: string;
  method?: string;
  /** 事前に知っている受取アドレス。402 が名乗る `payTo` との一致を要求する（§14.1 #2）。 */
  payee?: string;
  /** The network the vet402 reads name. Default: Solana mainnet for a base58 `payee`, Base for a 0x one, none without a payee. */
  network?: string;
  amountUsd?: number;
  maxPerTxUsd?: number;
  /**
   * 呼び手の規則（WINDOW_PLAN §3.2）。**値はそのまま SDK の `payOrRefuse` へ渡す**——
   * 判定ロジックを MCP に写さない。`requireVet402Allow: false` は「vet402 の ALLOW を要求しない」
   * で、代わりの床（`evidence.minSubgraphReceipts` 等）が必須。BLOCK と degraded は
   * `false` でも常に拒否（§3.2.1・SDK が持つ境界をそのまま通す）。
   */
  policy?: PayIfTrustedPolicy;
  /**
   * The Graph Gateway の API キー。**ツール入力には載せない**（LLM の文脈に鍵を通さない）——
   * `index.ts` が環境変数 `GRAPH_API_KEY` から渡す。`evidence.source` が `"subgraph"` / `"both"`
   * なのに無ければ、通信の前に `graph_key_not_configured` で拒否する。黙って vet402 だけで判定しない。
   */
  graphApiKey?: string;
  apiUrl?: string;
  apiKey?: string;
  /** 決定行の出所。既定 "mcp"（L1 台帳と混ぜない・F19/F20）。 */
  source?: string;
  /**
   * 共有ホスト（掲載中の受取人が 2 人以上）の未掲載の URL（resource_unresolved・判定なし）をどう扱うか。
   * 既定 "uncatalogued" = カタログ外と同じ（SDK が 402 の payTo と受取人スコアで判定）。"refuse" で払わない。
   */
  onUnresolved?: "uncatalogued" | "refuse";
  /** 売り手へ送る本文と見出し（0.3.7）。402 を読む要求と支払いつきの要求の両方に同じものを載せる。 */
  body?: string;
  headers?: Record<string, string>;
  /** 結果に載せる中身の文字数。長い中身と文字でない中身はファイルに全部書き、その場所を返す。 */
  maxContentChars?: number;
  /** 中身を書くディレクトリ（`VET402_PAID_CONTENT_DIR`）。 */
  contentDir?: string;
  /** 結果の分からない支払いを確かめる JSON-RPC（`VET402_PAYMENT_RPC_URL`）。省略は SDK の既定。 */
  paymentRpcUrl?: string;
  /** 再起動をまたいで支払いをおぼえる控え。省略はこのプロセスの中だけ。 */
  paymentJournal?: PayOrRefuseJournal;
  /** EVM の財布アドレス。署名者を読まず、拒否の前の支払い照会だけに使う。 */
  payerAddress?: string | null;
  /** Same, for a base58 payee. The address of the Solana wallet. */
  svmPayerAddress?: string | null;
  /** 前の支払いが中身なしで済んでいる時に、もう一度買う。 */
  allowRepeatPayment?: boolean;
  /** MCP stdio 入口だけが true を渡す。直接呼ぶ試験・組み込みは既定どおり繰り返し払える。 */
  holdUntilAcknowledged?: boolean;
  /** Shared spend ledger (both payment tools use the same instance). */
  spendLedger?: SpendLedger;
  /** What the spend ledger held when the tool call started. */
  callStart?: SpendLedgerCallStart;
  /** For spend-rule refusal summaries (which ceiling stopped). */
  ceilingResolution?: MaxPerTxUsdResolution;
  /** Infra notices when there is no live ledger (e.g. DIR=off peek). */
  additionalSpendReasonCodes?: string[];
};

type PayOrRefuseJournal = import("@vet402/sdk").SafePayJournal;

/** ツール入力に載せる policy。SDK の `PayPolicy` から **鍵だけを除いた**形。 */
export type PayIfTrustedPolicy = Omit<PayPolicy, "evidence"> & {
  evidence?: Omit<PayEvidencePolicy, "graphApiKey">;
};

/**
 * 判定の測定そのもの。**`/decision` の応答をそのまま通す**——とくに
 * `evidence[]` は要素を組み替えない。各行の `source`（"vet402" / "subgraph"）が
 * 落ちると、審査員が「どの台帳を読んだ答えか」を目で追えなくなる（§2 #3・G21c）。
 */
export type PayIfTrustedMeasurement = {
  recommendation: string | null;
  reason_codes: string[];
  facts: Record<string, unknown>;
  evidence: Record<string, unknown>[];
  rules_version: string | null;
  degraded: boolean | null;
  /**
   * サーバが呼び手の policy を当てた結果（`/decision` の `caller_policy`・§16.3・2026-09-07）。
   * **組み替えずに透過する。** 送っていない／古いサーバの応答では null（無いものを作らない）。
   */
  caller_policy: CallerPolicy | null;
};

export type PayIfTrustedResult = {
  /** PAID = 署名して売り手が受理した / REFUSE = 署名前に止めた / FAILED = 署名後に決済されなかった。 */
  decision: "PAID" | "REFUSE" | "FAILED";
  safe_to_pay: boolean;
  /** 機械可読な固定語彙。サーバの reason_codes をそのまま含む。 */
  refuse_reasons: string[];
  summary: string;
  /** 署名が実在するか。FAILED でも true——隠さない（§4 E18）。 */
  signed: boolean;
  /**
   * お金がどうなったか（0.3.7）。`paid` = 動いた / `may_have_paid` = 動いたかもしれない・これから動くかもしれない /
   * `not_paid` = 動いていない。前の支払いのために断った時は、前の支払いの状態を言う。
   */
  payment_state: ToolPaymentState;
  /** 買った中身。応答が無ければ null（0.3.7）。 */
  response: PaidContent | null;
  attested: boolean;
  txHash: string | null;
  /** 署名した EIP-3009 認可の nonce。拒否経路では null＝「署名が存在しない」の機械可読な印。 */
  nonce: string | null;
  /**
   * §14.1 #5: `PAYMENT-RESPONSE` は売り手の**主張**であって `settled` ではない。
   * チェーンで再読した照合器だけが `settled` を名乗れるので、ここは `settle_claimed` まで。
   */
  settlement: "settle_claimed" | null;
  measurement: PayIfTrustedMeasurement;
  /** The network the decision was read for. Null when no network was named. vet402 then reads the Base listing first. */
  decision_network?: string | null;
  /**
   * SDK の `payOrRefuse` が出した決定行（`PayDecisionRecord`）を**そのまま**通す。
   * `evidence[]` には `/decision` の行に加えて The Graph subgraph の行（`source: "subgraph"`・
   * `receipts`・`block.number`）が載り、`verdict_source` と `policy_override` が
   * 「誰の規則で通したか・何を免除しどの床をいくつで満たしたか」を持つ。
   * `payOrRefuse` に到達する前に止まったときは null。
   */
  decision_record: PayDecisionRecord | null;
  /** EIP-3009 validBefore (unix seconds) when FAILED with a live authorization. */
  validBefore?: string | null;
};

const RESOURCE_ID_RE = /^[0-9a-f]{64}$/;

/** The payee decides the chain the payment is made on, so the decision is read for the listing on that chain. */
function decisionNetworkOf(input: PayIfTrustedInput): string | undefined {
  if (input.network !== undefined) return input.network;
  if (typeof input.payee !== "string") return undefined;
  return SOLANA_PAYEE_RE.test(input.payee) ? SOLANA_MAINNET_NETWORK : BASE_MAINNET_NETWORK;
}

function earlierLookup(input: PayIfTrustedInput): Parameters<typeof applyEarlierPayment>[1] {
  if (typeof input.resource !== "string") return null;
  const solanaPayee = typeof input.payee === "string" && SOLANA_PAYEE_RE.test(input.payee);
  return {
    url: input.resource,
    method: input.method,
    body: input.body ?? null,
    payer: (solanaPayee ? input.svmPayerAddress : input.payerAddress) ?? null,
    paymentJournal: input.paymentJournal,
    ...(input.spendLedger === undefined ? {} : { spendLedger: input.spendLedger }),
    ...(input.paymentRpcUrl ? { rpcUrl: input.paymentRpcUrl } : {}),
    ...(input.solanaRpcUrl ? { svmRpcUrl: input.solanaRpcUrl } : {}),
    fetch: input.fetch,
  };
}

/** 判定を引き、全部の関門を通ったときにだけ signer へ到達する。 */
export async function payIfTrusted(input: PayIfTrustedInput): Promise<PayIfTrustedResult> {
  const notes: string[] = [];
  let result = await payIfTrustedCore(input, notes);
  result.decision_network = decisionNetworkOf(input) ?? null;
  if (result.decision === "REFUSE") {
    result = await applyEarlierPayment(result, earlierLookup(input));
  }
  const journalNote = result.signed ? paymentJournalNote() : null;
  if (journalNote !== null) notes.push(journalNote);
  const dr = result.decision_record;
  const spendRule = dr !== null && dr !== undefined && typeof dr.spend_rule === "string" ? dr.spend_rule : undefined;
  const spendRuleCapUsd =
    dr !== null && dr !== undefined && typeof dr.spend_rule_cap_usd === "number" ? dr.spend_rule_cap_usd : undefined;
  const busyFiles =
    dr !== null && dr !== undefined && Array.isArray(dr.spend_ledger_busy_files)
      ? dr.spend_ledger_busy_files.filter((p): p is string => typeof p === "string")
      : undefined;
  const reasonCodes = [
    ...result.refuse_reasons,
    ...(Array.isArray(dr?.reason_codes) ? dr.reason_codes : []),
    ...(input.additionalSpendReasonCodes ?? []),
  ];
  if (input.ceilingResolution !== undefined) {
    notes.push(
      ...spendSummaryExtras({
        reasonCodes,
        spendRule,
        ceiling: input.ceilingResolution,
        spendRuleCapUsd,
        busyFiles,
      }),
    );
  }
  const peekCodes = input.additionalSpendReasonCodes ?? [];
  if (peekCodes.length > 0 && result.decision_record !== null && result.decision_record !== undefined) {
    const existing = Array.isArray(result.decision_record.reason_codes) ? result.decision_record.reason_codes : [];
    const merged = [...existing];
    for (const code of peekCodes) {
      if (!merged.includes(code)) merged.push(code);
    }
    result.decision_record = { ...result.decision_record, reason_codes: merged };
  }
  if (notes.length > 0) result.summary = [result.summary, ...notes].filter(Boolean).join(" ");
  return result;
}

async function payIfTrustedCore(input: PayIfTrustedInput, notes: string[]): Promise<PayIfTrustedResult> {
  if (typeof input.fetch !== "function") {
    throw new Error("invalid_fetch: pass the fetch implementation pay_if_trusted should use");
  }
  if (typeof input.resourceId !== "string" || !RESOURCE_ID_RE.test(input.resourceId)) {
    throw new Error(
      "invalid_resource_id: pass sha256(\"<METHOD> <canonical url>\") as 64 lowercase hex — " +
        "get it from GET /api/v1/resolve?q=<url>",
    );
  }
  // method は /resolve の問いに入る（2026-09-29）。文字列でなければ呼び出し側エラー（何も引かない）。
  if (input.method != null && typeof input.method !== "string") {
    throw new Error("invalid_method: pass the resource's HTTP method as a string such as GET or POST");
  }
  // signer は**検査しない**。検査は参照であり、参照した時点で第1層の主張が崩れる。
  assertPolicy(input.policy);
  // apiUrl は文字列でなければ呼び出し側エラー（2026-09-08 境界表・`5.replace` の TypeError は理由を言わない）。
  if (input.apiUrl != null && typeof input.apiUrl !== "string") {
    throw new Error("invalid_api_url: pass the vet402 API origin as a string");
  }

  const apiUrl = (input.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const rawTimeout = Number(process.env.VOUCH_TIMEOUT_MS);
  const vet402TimeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 10_000;
  const fetchFn = createMcpBoundedFetch(apiUrl, vet402TimeoutMs, input.fetch);
  const requireVet402Allow = input.policy?.requireVet402Allow !== false;
  const wantedSource = input.policy?.evidence?.source ?? "vet402";

  // --- 1.5 The Graph を読むと宣言したのに鍵が無い → 通信の前に拒否 ---
  // ここで黙って vet402 だけで判定すると、「床を指定したのに効いていない」が壊れて見えない。
  if ((wantedSource === "subgraph" || wantedSource === "both") && !input.graphApiKey) {
    return refuse(
      measure(null),
      ["evidence_unavailable", "subgraph_evidence_unavailable", "graph_key_not_configured"],
      "policy.evidence.source asks for The Graph, but this server has no Graph Gateway key: set GRAPH_API_KEY " +
        "in the MCP server's env block (it is never taken from tool input). Nothing was read and nothing was signed.",
    );
  }
  // vet402 の API（/resolve・/decision）へ出す要求のヘッダ。`vet402-mcp/<版>` を名乗る。売り手への要求には使わない
  // （支払いは SDK の `payOrRefuse` が出し、SDK は売り手に名乗らない）。
  const headers: Record<string, string> = {
    "User-Agent": MCP_USER_AGENT,
    ...(input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}),
  };

  // --- 1.8 払う URL をサーバの正規化に通す（2026-09-29 監査 7 周目・高）---
  // 凍結中の SDK は resource_id を生の URL から作る。表記が違う（末尾スラッシュ・ホストの大文字・:443・クエリの
  // 並び）と /decision は 404 になり、「カタログ外」として受取人スコアで払えてしまう——BLOCK の資源にも。
  // だから払う前に /resolve で「この method のこの URL の正規の resource_id」を引き、判定も SDK もその id で引く。
  //   - 掲載に結べた → その id を使う（渡された resourceId と違えば summary に書く）
  //   - 結べない → /decision の 404 に url= を付けて host_known / host_sellers を聞く（下の 2）
  //   - 結べずホストにも無い → 本当にカタログ外の候補。/decision の 404 が host_known: false と言ったときだけ SDK へ
  //   - /resolve が読めない → 払わない（evidence_unavailable）
  const network = decisionNetworkOf(input);
  let resourceId = input.resourceId;
  /** /resolve が URL を掲載に結べず、そのホストにも掲載が無いと言った。 */
  let resourceUnlisted = false;
  if (typeof input.resource === "string") {
    const method = (input.method ?? "GET").toUpperCase();
    let resolved: unknown = null;
    let resolvedOk = false;
    try {
      const r = await fetchFn(
        `${apiUrl}/resolve?q=${encodeURIComponent(input.resource)}&method=${encodeURIComponent(method)}${network === undefined ? "" : `&network=${encodeURIComponent(network)}`}`,
        { headers },
      );
      try {
        resolved = await r.json();
      } catch {
        resolved = null;
      }
      resolvedOk = r.ok === true && resolved !== null && typeof resolved === "object" && !Array.isArray(resolved);
    } catch {
      resolvedOk = false;
    }
    if (!resolvedOk) {
      return refuse(
        measure(null),
        ["evidence_unavailable"],
        "vet402 could not canonicalize the resource URL (/resolve did not answer), so it cannot tell which listing this URL is — no answer is not an ALLOW.",
      );
    }
    const hit = (resolved as { resource?: { resource_id?: unknown } }).resource;
    if (hit && typeof hit.resource_id === "string" && RESOURCE_ID_RE.test(hit.resource_id)) {
      if (hit.resource_id !== resourceId) {
        notes.push(
          `The resourceId you passed (${resourceId}) is not the id vet402 gives ${method} ${input.resource}; ` +
          `the decision and the payment used vet402's id ${hit.resource_id}.`,
        );
      }
      resourceId = hit.resource_id;
    } else {
      // 掲載に結べない。ホストに掲載があるかは /resolve の endpoints（サブドメイン・取り下げ済みを含む）では
      // 決めない——/decision の 404 の host_known（同じホストの掲載中の出品だけ）で決める（2026-09-29 独立レビュー）。
      resourceUnlisted = true;
    }
  }

  // --- 2. 判定 ---
  let body: unknown = null;
  /** `/decision` が 404 not_found（カタログ外）。判定は SDK が 402 の payTo と受取人スコアで出す（I23）。 */
  let uncatalogued = false;
  // 呼び手の policy をサーバにも当てさせる（§16.3）。amountUsd / maxPerTxUsd / L1 の床を名乗ると、
  // サーバは判定と同じ文書に `caller_policy` を SDK と同じ語で足す。subgraph の床は送らない。
  const l1Floor = input.policy?.evidence?.minL1Deliveries;
  const l1FloorSent = l1Floor !== undefined && (wantedSource === "vet402" || wantedSource === "both");
  // `requireVet402Allow` も鏡写しにする（サーバ既定 true・2026-09-07 後段）。免除（false）はサーバが
  // 当てられる床（L1 ≥1）を一緒に送るときだけ宣言する。subgraph だけの床を根拠にした免除はサーバでは
  // 代わりにならず（読めない）、床なしの false は 400 `invalid_policy` になる。そのときは宣言せず、
  // サーバは既定の true を当てる——WARN なら `payee_recommendation_not_allow` が返るが、それは
  // 「こちらが要求しないと決めた語」なので第 3.1 段では止めない（下の waiverDeclared）。
  const waiverDeclared = !requireVet402Allow && l1FloorSent && (l1Floor as number) >= 1;
  const decisionQuery = decisionQueryString({
    role: "payer",
    ...(network === undefined ? {} : { network }),
    ...(typeof input.amountUsd === "number" ? { amountUsd: input.amountUsd } : {}),
    ...(typeof input.maxPerTxUsd === "number" ? { maxPerTxUsd: input.maxPerTxUsd } : {}),
    ...(l1FloorSent ? { minL1Deliveries: l1Floor } : {}),
    ...(requireVet402Allow || waiverDeclared ? { requireVet402Allow } : {}),
  });
  try {
    // url= を付けると、404 のときサーバがそのホストに掲載があるか（host_known）を答える。
    const urlQuery = typeof input.resource === "string" ? `&url=${encodeURIComponent(input.resource)}` : "";
    const response = await fetchFn(`${apiUrl}/resources/${resourceId}/decision?${decisionQuery}${urlQuery}`, { headers });
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (response.status === 404 && (body as { error?: unknown } | null)?.error === "not_found") {
      // カタログ外（§3.1）。`getResource()` は resource_id の単純照会なので未登録は必ずここ。
      // SDK の `payOrRefuse` は 402 の payTo ＋ 受取人スコア ＋ 宣言された床で判定できる（I23）が、
      // それには **402 を返す URL** が要る。`resource` が無ければ判定材料が存在しないので、
      // 従来どおり「読めなかったのだから払わない」で止める（H11）。
      if (typeof input.resource !== "string") {
        return refuse(
          measure(body),
          ["evidence_unavailable"],
          "This resource is not in vet402's catalogue (decision 404) and no resource URL was given, so there is " +
            "no 402 challenge to judge from. Pass resource (the URL that answers 402), payee and amountUsd to let " +
            "payOrRefuse judge from the 402's payTo, the payee score and your evidence floors.",
        );
      }
      // 2026-09-29 監査 7 周目＋独立レビュー: 404 の host_known は「同じホスト（サブドメインを含めない）に掲載中の
      // 出品がある」、host_sellers はその受取人の人数。
      //   - host_known: true・受取人 1 人以下 → その売り手の掲載の別の書き方かもしれない。払わない
      //   - host_known: true・受取人 2 人以上（共有ホスト）→ どの売り手の URL か分からない。払わない（SDK の payOrRefuse も同じ）
      //   - host_known: false → カタログ外（取り下げ済みの出品だけのホストもここ）
      //   - それ以外（理由の分からない 404・URL が掲載に結べたのに 404）→ 払わない
      const hostKnown = (body as { host_known?: unknown } | null)?.host_known;
      const hostSellers = (body as { host_sellers?: unknown } | null)?.host_sellers;
      if (hostKnown === true) {
        const sellers =
          typeof hostSellers === "number" && Number.isInteger(hostSellers) && hostSellers > 0 ? hostSellers : 1;
        const who = sellers === 1 ? "one seller" : `${sellers} sellers`;
        return refuse(
          measure(body),
          ["resource_unresolved_host_known", "evidence_unavailable"],
          `The decision answered 404, but vet402 has live listings from ${who} on this URL's host, so it may be another spelling of a listed URL. ` +
            "Not treated as an unlisted seller. Resolve the URL with /api/v1/resolve and pay the listed URL.",
        );
      } else if (hostKnown !== false || !resourceUnlisted) {
        return refuse(
          measure(body),
          ["evidence_unavailable"],
          "The decision answered 404 without saying why (host_known was not false, or the URL resolved to a listing), " +
            "so this cannot be told apart from a listed resource under another id — no answer is not an ALLOW.",
        );
      } else {
        uncatalogued = true;
      }
    } else if (!response.ok) {
      // Carry the server's own error word (e.g. `rate_limited` for the key-less
      // per-IP window, `missing_api_key` / `invalid_api_key`) as a reason: same
      // failure shape, and the model can tell "wait" from "fix the key".
      const serverError = (body as { error?: unknown } | null)?.error;
      const serverWord =
        typeof serverError === "string" && /^[a-z0-9_]+$/.test(serverError) ? serverReasonCodes([serverError]) : [];
      const limitHint =
        serverWord[0] === "rate_limited" || serverWord[0] === "keyless_daily_limit"
          ? ` ${serverWord[0] === "keyless_daily_limit" ? `${KEYLESS_DAILY_LIMIT_HINT} ` : ""}${PRO_KEYLESS_LIMIT_HINT}`
          : "";
      return refuse(
        measure(body),
        ["evidence_unavailable", ...serverWord],
        `The decision could not be read (HTTP ${response.status}${serverWord.length ? ` ${serverWord[0]}` : ""}) — no answer is not an ALLOW.${limitHint}`,
      );
    }
  } catch {
    return refuse(measure(null), ["evidence_unavailable"], "The decision lookup did not answer — no answer is not an ALLOW.");
  }

  const m = measure(body);
  // 払う URL は掲載に無いのに、渡された resourceId は別の掲載の判定を返した——その判定はこの URL の判定ではない。
  if (resourceUnlisted && !uncatalogued) {
    return refuse(
      m,
      ["resource_id_mismatch", "evidence_unavailable"],
      `resourceId names a listing, but ${input.resource} is not that listing (it resolves to no listing), so that decision does not apply to this URL.`,
    );
  }
  // サーバの判定本文の語。この先の refuse には**この配列**を通す（`m.reason_codes` の裸の string[] は受けない）。
  // 2026-09-29 監査 5 周目: 拒否の理由にならない語（l0_pass・l1_delivered …）は refuse_reasons に混ぜない。
  // 全部の語は measurement.reason_codes にそのまま残る。
  // The server says this in a field of its own, not in reason_codes. The word is passed on as the server spells it.
  const networkUnmatched = (body as { network_unmatched?: unknown } | null)?.network_unmatched === true;
  const serverWords = [...(serverReasonCodes(refusalReasonCodes(m.reason_codes))), ...serverReasonCodes(networkUnmatched ? ["network_unmatched"] : [])];

  // --- 3. degraded / ALLOW でない ---
  // カタログ外には判定本文が無い。この段の検査は判定本文に対するものなので飛ばし、
  // 受取人スコアの degraded / BLOCK / 非 ALLOW は SDK の 3' 段がそのまま持つ（H10）。
  if (!uncatalogued && m.degraded === true) {
    return refuse(m, [...serverWords, "evidence_unavailable"], "Do not pay: an input could not be measured, so this body is a refusal, not a measurement.");
  }
  // --- 3.1 サーバが呼び手の policy を当てて REFUSE と言った → **その語で**止める（§16.3）---
  // 語はサーバの `caller_policy.reason_codes` そのまま（SDK の PayRefuseReason と同じ）。ローカルの
  // 関門（SDK の payOrRefuse）は第 5 段に残るので二重防御。BLOCK / degraded / 上限 / 床のどれで
  // 落ちたかが、支払い先を知らない空撃ちでも機械可読で返る。
  // 免除をサーバへ宣言できなかったとき（subgraph だけの床）、サーバが返す唯一の語が
  // `payee_recommendation_not_allow` なら、それは呼び手が要求しない関門であって拒否ではない。
  // その語は measurement.caller_policy にそのまま残り、床は SDK の段（3.6）が当てる。
  const onlyUndeclaredWaiverWord =
    !requireVet402Allow && !waiverDeclared && m.caller_policy?.reason_codes.every((w) => w === "payee_recommendation_not_allow") === true;
  if (!uncatalogued && m.caller_policy?.verdict === "REFUSE" && !onlyUndeclaredWaiverWord) {
    const words = serverReasonCodes(m.caller_policy.reason_codes);
    return refuse(
      m,
      [...serverWords, ...words],
      `Do not pay: your own policy refused it (${words.join(", ") || "caller_policy"}) — recommendation ${m.recommendation ?? "absent"}.`,
    );
  }
  // `requireVet402Allow: false` のときは ALLOW でない判定を**ここでは**止めない。BLOCK・床・
  // degraded の境界は `payOrRefuse` が持ち（§3.2.1）、そこへ通すために非 ALLOW を先へ渡す。
  // MCP に同じ境界を写すと、次に SDK が境界を直したときこちらだけ古いまま残る（§14.2）。
  if (!uncatalogued && networkUnmatched) {
    return refuse(
      m,
      [...serverWords, "payee_recommendation_not_allow"],
      `Do not pay: vet402 lists this URL on another network and has no verdict for it on ${network ?? "this one"}.`,
    );
  }
  if (!uncatalogued && m.recommendation !== "ALLOW" && requireVet402Allow) {
    return refuse(m, [...serverWords, "payee_recommendation_not_allow"], `Do not pay: the recommendation is ${m.recommendation ?? "absent"}, not ALLOW.`);
  }

  // --- 4. ALLOW でも、払う相手を知らなければ払わない ---
  if (typeof input.payee !== "string" || typeof input.resource !== "string" || typeof input.amountUsd !== "number") {
    return refuse(
      m,
      [...serverWords, "payment_target_unknown"],
      `${m.recommendation ?? "absent"}, but pay_if_trusted was not told what to pay: pass resource, payee and amountUsd to execute the payment.`,
    );
  }

  const authKey = authorizationResourceKey({
    resourceUrl: input.resource,
    resourceId,
    payTo: input.payee,
  });
  // 同じ URL（表記違いを含む）の前の支払いは、最初に署名した URL で SDK に渡し、チェーンを読んで決めさせる。
  // 同じ掲載でもクエリか本文の違う要求は別の買い物だが、前の署名が生きている間は止める（今までどおり）。
  let resource = input.resource;
  if (authKey !== null && hasLiveAuthorization(authKey)) {
    const prior = liveAuthorization(authKey);
    const sameRequest =
      prior !== null &&
      normalizeResourceUrlForAuth(prior.resource) === normalizeResourceUrlForAuth(input.resource) &&
      prior.body === (input.body ?? "");
    if (sameRequest) {
      resource = prior.resource;
    } else if (prior === null || !prior.settled) {
      return {
        ...refuse(
          m,
          [...serverWords, "evidence_unavailable"],
          "Do not pay again yet: a prior authorization for this resource is still live until validBefore. " +
            "Reconcile the nonce with the chain or wait for validBefore before signing again.",
        ),
        payment_state: "may_have_paid",
      };
    }
  }

  // --- 5. ここから先だけが支払い。実装は ALLOW ブランチ内の動的 import（第3層）---
  // payee の形でレールが決まる（SDK と同じ規則）。base58 なら Solana の署名者だけを渡し、EVM の signer には触らない。
  // 署名者の**有無**だけを見る（`=== undefined` は Proxy の get を起こさない）。
  const solanaPayee = SOLANA_PAYEE_RE.test(input.payee);
  if (solanaPayee && (input.svmSigner === undefined || typeof input.solanaRpcUrl !== "string")) {
    throw new Error("invalid_payer: a base58 payee is paid on Solana — pass svmSigner and solanaRpcUrl (VOUCH_SOLANA_PAYER_SECRET_KEY / SOLANA_RPC_URL)");
  }
  const wallet = watchSignatures();
  const payer = solanaPayee
    ? { svm: { account: wallet.svm(input.svmSigner as PayIfTrustedSvmSigner), rpcUrl: input.solanaRpcUrl as string } }
    : { account: wallet.evm(input.signer) };
  // 確かめてから印を付けるまで await を挟まない（並行の呼び出しが同じ資源で2回署名しないため）。
  if (authKey !== null) markPendingAuthorization(authKey);
  let paid: Awaited<ReturnType<typeof import("@vet402/sdk").payOrRefuse>>;
  try {
  const { payOrRefuse } = await import("@vet402/sdk");
  const payOrRefuseInput = {
    payee: input.payee,
    resource,
    amountUsd: input.amountUsd,
    ...payer,
    fetch: fetchFn,
    method: input.method,
    ...(input.body === undefined ? {} : { body: input.body }),
    ...(input.headers === undefined ? {} : { headers: input.headers }),
    ...(input.paymentRpcUrl ? { rpcUrl: input.paymentRpcUrl } : {}),
    ...(input.paymentJournal === undefined ? {} : { paymentJournal: input.paymentJournal }),
    ...(input.allowRepeatPayment === true ? { allowRepeatPayment: true } : {}),
    ...(input.spendLedger === undefined ? {} : { spendLedger: input.spendLedger }),
    ...(input.callStart === undefined ? {} : { callStart: input.callStart }),
    checkBalance: true,
    ...(input.holdUntilAcknowledged === true ? { holdUntilAcknowledged: true as const } : {}),
    maxResponseBytes: MAX_CONTENT_BYTES,
    responseBodyTimeoutMs: READ_LIMIT_MS,
    // 1.8 で正規化した id（凍結中の SDK が生の URL から作る id を使わせない）。
    resourceId,
    apiUrl,
    apiKey: input.apiKey,
    source: input.source ?? "mcp",
    // 値をそのまま渡す。鍵だけは env から来たものをここで合流させる。
    policy: {
      ...input.policy,
      ...(input.maxPerTxUsd === undefined ? {} : { maxPerTxUsd: input.maxPerTxUsd }),
      ...(input.policy?.evidence
        ? { evidence: { ...input.policy.evidence, ...(input.graphApiKey ? { graphApiKey: input.graphApiKey } : {}) } }
        : {}),
    },
  } as unknown as Parameters<typeof payOrRefuse>[0];
  paid = await payOrRefuse(payOrRefuseInput);
  } catch (error) {
    if (wallet.signed()) {
      // SDK は署名の後に投げない。それでも投げた時は、お金が動いたかもしれないので、上限に数える結果として返す。
      if (authKey !== null) rememberLiveAuthorization(authKey, Math.floor(Date.now() / 1000) + 86_400, "", resource, false, input.body ?? "");
      return {
        ...refuse(m, serverReasonCodes(["after_payment_error"]), moneySummary({ state: "may_have_paid", answer: "none", url: resource, earlier: false, status: "failed" })),
        decision: "FAILED", signed: true, payment_state: "may_have_paid",
      };
    }
    // 署名の前の例外（RPC の一時的な失敗・URL の形・署名器の例外）。署名は無いので、印を戻す（adversary-N1）。
    if (authKey !== null) clearPendingAuthorization(authKey);
    if (wallet.asked()) {
      return refuse(m, serverReasonCodes(["wallet_did_not_sign"]), WALLET_ERROR_SUMMARY);
    }
    if (error instanceof Error && error.message.startsWith("payment_journal_unwritable")) {
      return refuse(m, serverReasonCodes(["payment_journal_unwritable"]), JOURNAL_UNWRITABLE);
    }
    throw error;
  }

  // SDK の決定行はサーバの reason_codes を既に含む。橋の測定と連結すると同じ語が2回並ぶので、
  // 順序を保ったまま重複だけ落とす（語を消したり並べ替えたりはしない）。
  const reasons = Array.isArray(paid.decision?.reason_codes) ? paid.decision.reason_codes : [];
  const merged = serverReasonCodes(refusalReasonCodes([...m.reason_codes, ...reasons]));
  const state: ToolPaymentState = paid.paymentState ?? (paid.status === "paid" ? "paid" : paid.signed ? "may_have_paid" : "not_paid");
  const response = await readPaidContent(paid.response, {
    ...(input.maxContentChars === undefined ? {} : { maxChars: input.maxContentChars }),
    ...(input.contentDir === undefined ? {} : { dir: input.contentDir }),
    reasonCodes: reasons,
  });
  const answer = answerKind({ status: response?.status ?? null, bytes: response?.total_bytes ?? 0, reasonCodes: reasons });
  if (paid.status === "refused") {
    if (authKey !== null) clearPendingAuthorization(authKey);
    // 前の支払いのために断った時は、その支払いの印を残す。
    if (authKey !== null && state === "not_paid") clearLiveAuthorization(authKey);
    const summary =
      paid.decision?.balance_shortfall !== undefined
        ? balanceShortfallSummary(paid.decision.balance_shortfall)
        : state === "not_paid"
        ? `Do not pay: ${reasons.join(", ") || "the payment gate refused"}.`
        : moneySummary({ state, answer: "none", url: resource, earlier: true, status: "refused", reasonCodes: reasons, previousPayment: paid.previousPayment });
    return {
      ...refuse(m, merged, summary),
      payment_state: state,
      signed: paid.signed,
      nonce: paid.nonce,
      decision_record: paid.decision,
      ...(paid.challenge !== null
        ? {
            x402_accept: {
              network: paid.challenge.network,
              amount: paid.challenge.amount,
              payTo: paid.challenge.payTo,
              asset: paid.challenge.asset,
            },
          }
        : {}),
      ...(paid.approval_hold_facts !== undefined ? { approval_hold_facts: paid.approval_hold_facts } : {}),
    };
  }
  if (paid.status === "failed") {
    const evmBefore = paid.receipt?.retry?.authorization?.validBefore ?? null;
    const validBeforeSec =
      solanaPayee
        ? Math.floor(Date.now() / 1000) + SOLANA_LIVE_AUTH_SECONDS
        : evmBefore !== null
          ? Number(evmBefore)
          : null;
    if (authKey !== null && state === "may_have_paid" && validBeforeSec !== null && Number.isFinite(validBeforeSec)) {
      rememberLiveAuthorization(authKey, validBeforeSec, paid.nonce ?? "", resource, false, input.body ?? "");
    } else if (authKey !== null && state === "paid") {
      // 払い終えて中身が無い。URL の書き方を変えた呼び直しも、同じ支払いとして 24 時間止める。
      rememberLiveAuthorization(authKey, Math.floor(Date.now() / 1000) + 86_400, paid.nonce ?? "", resource, true, input.body ?? "");
    } else if (authKey !== null) {
      clearPendingAuthorization(authKey);
    }
    // §4 E18: 署名は実在する。隠さない——認可は validBefore まで生きた金で、
    // 遅れて決済され得る。何に署名したか（nonce）が残らないと後から照合できない。
    return {
      decision: "FAILED",
      safe_to_pay: false,
      refuse_reasons: merged,
      summary:
        state === "may_have_paid"
          ? `${moneySummary({ state, answer, url: resource, earlier: false, status: "failed", reasonCodes: reasons })} ` +
            `It can settle until validBefore=${validBeforeSec ?? "unknown"}. The nonce is below.`
          : moneySummary({ state, answer, url: resource, earlier: false, status: "failed", reasonCodes: reasons }),
      signed: paid.signed,
      payment_state: state,
      response,
      attested: false,
      txHash: paid.txHash,
      nonce: paid.nonce,
      validBefore: validBeforeSec !== null ? String(validBeforeSec) : null,
      settlement: null,
      measurement: m,
      decision_record: paid.decision,
    };
  }
  if (authKey !== null) clearLiveAuthorization(authKey);
  // 空の答え。URL の書き方を変えた呼び直しも、同じ支払いとして止める（allow_repeat_payment で買い直せる）。
  if (authKey !== null && answer === "empty") {
    rememberLiveAuthorization(authKey, Math.floor(Date.now() / 1000) + 86_400, paid.nonce ?? "", resource, true, input.body ?? "");
  }
  return {
    decision: "PAID",
    safe_to_pay: true,
    refuse_reasons: [],
    summary:
      `Paid. ${
        reasons.includes("settlement_confirmed_on_chain")
          ? `The chain shows the payment${paid.txHash ? ` in ${paid.txHash}` : ""}.`
          : `The seller claims settlement${paid.txHash ? ` in ${paid.txHash}` : ""}. That claim is not yet an on-chain confirmation.`
      } ${
        answer === "arrived"
          ? "The answer is in response."
          : "The answer is empty. Calling again with the same request signs nothing. If an empty answer is what this seller sells and you want another one, pass allow_repeat_payment: true."
      }`,
    signed: paid.signed,
    payment_state: state,
    response,
    attested: paid.attested,
    txHash: paid.txHash,
    nonce: paid.nonce,
    settlement: "settle_claimed",
    measurement: m,
    decision_record: paid.decision,
  };
}

/** `/decision` の応答を**組み替えずに**測定として持つ。読めない体は空で埋める。 */
function measure(body: unknown): PayIfTrustedMeasurement {
  const b = (body !== null && typeof body === "object" ? body : {}) as Record<string, unknown>;
  return {
    recommendation: typeof b.recommendation === "string" ? b.recommendation : null,
    reason_codes: Array.isArray(b.reason_codes) ? b.reason_codes.filter((r): r is string => typeof r === "string") : [],
    facts: b.facts !== null && typeof b.facts === "object" ? (b.facts as Record<string, unknown>) : {},
    // **そのまま通す。** 行を作り直すと `source` / `subgraphId` / `block` が落ちる。
    evidence: Array.isArray(b.evidence) ? (b.evidence as Record<string, unknown>[]) : [],
    rules_version: typeof b.rules_version === "string" ? b.rules_version : null,
    degraded: typeof b.degraded === "boolean" ? b.degraded : null,
    caller_policy: isCallerPolicy(b.caller_policy) ? b.caller_policy : null,
  };
}

/** 形だけ見る（verdict と reason_codes が読めること）。中身の語はサーバのものをそのまま通す。 */
function isCallerPolicy(v: unknown): v is CallerPolicy {
  if (v === null || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  return (p.verdict === "ALLOW" || p.verdict === "REFUSE") && Array.isArray(p.reason_codes);
}

function refuse(
  measurement: PayIfTrustedMeasurement,
  refuse_reasons: (RefuseReason | ServerReasonCode)[],
  summary: string,
): PayIfTrustedResult {
  return {
    decision: "REFUSE",
    safe_to_pay: false,
    refuse_reasons,
    summary,
    signed: false,
    payment_state: "not_paid",
    response: null,
    attested: false,
    txHash: null,
    nonce: null,
    settlement: null,
    measurement,
    decision_record: null,
  };
}

/**
 * 呼び出し側の誤りを、通信の前に落とす。**正典は SDK の `assertEvidencePolicy` /
 * `assertOverridePolicy`**（`packages/sdk/src/pay-or-refuse.ts`）で、語も同じにしてある。
 * ここに写しがあるのは、SDK が ALLOW ブランチ内の動的 import でしか読み込まれないため——
 * 写しが無いと、`requireVet402Allow: false` に床が無い誤りが `payment_target_unknown` 等の
 * 別の理由に化けて、呼び手に原因が届かない。SDK 側の検査も生きているので、写しが古くなっても
 * 判定が緩くなることはない（`payOrRefuse` が同じ誤りを再び throw する）。
 */
export function assertMcpPayPolicy(policy: PayIfTrustedPolicy | undefined): void {
  assertPolicy(policy);
}

function assertPolicy(policy: PayIfTrustedPolicy | undefined): void {
  if (!policy) return;
  const evidence = policy.evidence;
  if (evidence) {
    const wanted = evidence.source ?? "vet402";
    if (wanted !== "vet402" && wanted !== "subgraph" && wanted !== "both") {
      throw new Error(`invalid_evidence_policy: unknown evidence source ${JSON.stringify(wanted)}`);
    }
    if (evidence.minSubgraphReceipts !== undefined && wanted !== "subgraph" && wanted !== "both") {
      throw new Error(
        `invalid_evidence_policy: minSubgraphReceipts needs evidence.source "subgraph" or "both", got ${JSON.stringify(wanted)}. ` +
          "It would otherwise be ignored in silence — the floor you set would never be applied.",
      );
    }
    if (evidence.minL1Deliveries !== undefined && wanted !== "vet402" && wanted !== "both") {
      throw new Error(
        `invalid_evidence_policy: minL1Deliveries needs evidence.source "vet402" or "both", got ${JSON.stringify(wanted)}. ` +
          "It would otherwise be ignored in silence — the floor you set would never be applied.",
      );
    }
  }
  if (policy.requireVet402Allow !== false) return;
  const floors = [evidence?.minL1Deliveries, evidence?.minSubgraphReceipts];
  if (floors.some((floor) => typeof floor === "number" && floor > 0)) return;
  throw new Error(
    "invalid_policy: requireVet402Allow: false waives vet402's verdict, so it needs at least one " +
      "evidence floor above zero (policy.evidence.minL1Deliveries or policy.evidence.minSubgraphReceipts). " +
      "Without one, nothing would judge this payment — a floor of 0 judges nothing either.",
  );
}
