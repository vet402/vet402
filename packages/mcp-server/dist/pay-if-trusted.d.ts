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
import { type CallerPolicy } from "./api-client.js";
import { type PaidContent, type ToolPaymentState } from "./paid-content.js";
import type { PayDecisionRecord, PayEvidencePolicy, PayPolicy, SpendLedger, SpendLedgerCallStart, SvmPayerAccount } from "@vet402/sdk";
import type { MaxPerTxUsdResolution } from "./ceiling.js";
/** Solana の base58 アドレス。SDK の `payOrRefuse` がレールを決めるのと同じ形（0x でなければこれ）。 */
export declare const SOLANA_PAYEE_RE: RegExp;
export declare const BASE_MAINNET_NETWORK = "eip155:8453";
export declare const SOLANA_MAINNET_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
/** vet402 allows the seller, and the per-payment ceiling is the only thing that refused. */
export declare function refusedOnlyByCeiling(result: PayIfTrustedResult): boolean;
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
export declare const REFUSE_REASONS: readonly ["evidence_unavailable", "subgraph_evidence_unavailable", "graph_key_not_configured", "payee_recommendation_not_allow", "payment_target_unknown", "resource_unresolved_host_known", "resource_unresolved", "resource_id_mismatch"];
export type RefuseReason = (typeof REFUSE_REASONS)[number];
/**
 * 署名者。**ALLOW ブランチに入るまで、この値のプロパティには一度も触らない。**
 * `typeof signer.signTypedData === "function"` と書いた瞬間に拒否経路から
 * signer へのプロパティ参照が発生し、「到達できない」が嘘になる（第1層）。
 */
export type PayIfTrustedSigner = {
    address: string;
    signTypedData: (typedData: {
        domain: Record<string, unknown>;
        types: Record<string, {
            name: string;
            type: string;
        }[]>;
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
/** 判定を引き、全部の関門を通ったときにだけ signer へ到達する。 */
export declare function payIfTrusted(input: PayIfTrustedInput): Promise<PayIfTrustedResult>;
/**
 * 呼び出し側の誤りを、通信の前に落とす。**正典は SDK の `assertEvidencePolicy` /
 * `assertOverridePolicy`**（`packages/sdk/src/pay-or-refuse.ts`）で、語も同じにしてある。
 * ここに写しがあるのは、SDK が ALLOW ブランチ内の動的 import でしか読み込まれないため——
 * 写しが無いと、`requireVet402Allow: false` に床が無い誤りが `payment_target_unknown` 等の
 * 別の理由に化けて、呼び手に原因が届かない。SDK 側の検査も生きているので、写しが古くなっても
 * 判定が緩くなることはない（`payOrRefuse` が同じ誤りを再び throw する）。
 */
export declare function assertMcpPayPolicy(policy: PayIfTrustedPolicy | undefined): void;
export {};
