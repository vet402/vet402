// ============================================================
// vet402 Observatory L0 — no-purchase probe (design §4).
//
// What a probe is: one request sent with the CATALOG-DECLARED method,
// expecting the x402 payment wall (HTTP 402 + parseable accepts[]) to stop
// it before anything executes. The 402 itself is the observable — no
// payment is ever attached, so a healthy endpoint bills nothing and runs
// nothing.
//
// #3113 guard (the module's founding constraint):
//   - method comes from the catalog declaration when declared;
//   - undeclared method → GET (製品定義書 §6.1・2026-09-02。それ以前は
//     「推測しない」として unverified にしていた。GET は x402 の壁に対して
//     副作用の無い最小の問い合わせであり、仕様がこれを既定に置いた);
//   - POST probes carry an empty JSON body — the x402 wall sits in front of
//     the handler, so a compliant server answers 402 before parsing. If a
//     server instead answers 2xx, that fact is recorded (no_402) and the
//     prober does NOT retry — one accidental execution is one too many.
//     Exception (2026-11-22, owner approval 22:10): a POST row vet402 added itself
//     (source = 'operator') carries its example body from operator-listings.ts.
//
// Verdict vocabulary is closed: pass | fail | unverified.
//   fail-closed direction is toward `unverified` — "no proof" ≠ "dead".
// Publication additionally gates single fails (legal multiple-measurement
// condition): see publishedVerdict().
// ============================================================

import { readBodyCappedDetailed } from "@/lib/net/read-capped";
import { UnsafeTargetError, createSafeFetchImpl } from "@/lib/net/safe-fetch";
import { redactCredentials } from "./redact";
import { parseChallenge, type ChallengeAccept as EnvelopeAccept } from "./x402-payer";
import { toCaip2 } from "./chains";
import { offeredAtOrBelowListing } from "./price-at-or-below";
import { PATH_TEMPLATE_REASON, isPathTemplate } from "./path-template";
import { MPP_DIRECTORY_SOURCE, TEMPO_MAINNET_CAIP2, mppChallengeToAccept, parseMppChallengesFromHeaders } from "./mpp-payer";
import { OPERATOR_SOURCE, operatorExampleBody } from "./operator-listings";
import { PAY_SKILLS_SOURCE, paySkillsExampleBody } from "./pay-skills-listings";
import { resourceDescriptionFrom402 } from "./l0-resource-description";
import { parseSellerJson } from "./json-depth";
import { PROTECT_EXTENSION, protectMarkOf, type ProtectMark } from "@/lib/protect-terms/l0-mark";

/**
 * MPP の壁が支払いを求める**前に**要求の形を検証した（challenge 無しの 400/422）ときの理由語。
 * vet402 は要求の本文を推測して送らない（L0 は 1 要求・副作用なし・方法論 §1）ので、その endpoint は
 * 測れていない＝ unverified。2026-09-18 の独立レビューで「OpenAPI から本文を組んで再試行」は外した
 * （売り手のハンドラが受理する形の本文は、壁が支払いを求めなければ sign-up・SMS などを実行させうる）。
 */
export const REQUEST_SHAPE_REASON = "request_shape" as const;
/** mppx の client が既定で送る値（AcceptPayment.resolve([tempo.charge()]) の実測）。MPP の壁はこれを見て challenge を出す（govlaws 実測: 無いと 200 の HTML）。 */
export const MPP_ACCEPT_PAYMENT = "tempo/charge";
/** MPP の壁が「要求の形」を支払いより先に検証したと読む HTTP 状態（実測: 400 が 477 件）。 */
export const REQUEST_SHAPE_HTTP = new Set([400, 422]);

/**
 * L0 が 402 の本文を読む上限（バイト）。2026-09-29 監査 5 周目まで 4,000 だった。x402 v1 の封筒は
 * 本文にしか載らず、`resource`・`description`・`outputSchema` を含めると 4 KB を超える売り手が
 * いる（api.strale.io の v1 出品は 4,290〜7,451 バイト、api.truthbear.co は 25,189 バイト・実測）。
 * 4,000 で切ると JSON が閉じず、正しい封筒を accepts_invalid と誤判定していた（計器の誤り）。
 * 上限そのものは残す（readBodyCapped の目的＝敵対的な巨大本文でメモリを食わせない）。
 */
export const L0_BODY_CAP_BYTES = 64 * 1024;
/** 上限の変更が本番に載った日（UTC）。これより前の accepts_invalid は 4,000 バイトで読んだ行。 */
export const L0_BODY_CAP_RAISED_ON = "2026-09-29";
/** 4,000 バイトで読んでいた頃の上限（記録頁が古い行を説明するために使う）。 */
export const L0_LEGACY_BODY_CAP_BYTES = 4_000;
/**
 * 402 の本文が上限を超え、封筒が読み切れなかった。封筒が壊れているのか、我々が読まなかったのかを
 * 区別できないので unverified（売り手の不備として数えない）。
 */
export const BODY_OVER_CAP_REASON = "body_over_cap" as const;
/** 402 の本文の読み取りが途中で切れた（ヘッダから封筒が読めないとき）。売り手の fail にしない。 */
export const BODY_READ_ERROR_REASON = "body_read_error" as const;
/**
 * CDP Bazaar の宣言が古く、402 の payTo/network をカタログ宣言と照合できない（unverified・fail ではない）。
 * 価格の不一致だけは古い宣言では照合しない（2026-12-10）。
 */
export const STALE_DECLARATION_REASON = "stale_declaration" as const;

export type ProbeTarget = {
  resourceUrl: string;
  /** Catalog-declared method or null (undeclared → probed with GET, §6.1). */
  method: string | null;
  /** Catalog-declared facts to cross-check against the live 402 challenge. */
  payTo: string | null;
  network: string | null;
  priceAmount: string | null;
  priceAsset: string | null;
  /**
   * x402_endpoints.source（2026-09-17）。`mpp_directory` の endpoint は MPP の壁
   * （WWW-Authenticate: Payment …）だけを合格にする——x402 の封筒が返っても pass にしない。
   * 省略時（旧呼び手・demo）は出どころを問わない。
   */
  source?: string | null;
  /**
   * cdp_bazaar で宣言が今のものでないとき（declaration-current.ts）。価格・payTo/network の
   * 照合を省略する（skip ≠ fail）。402 の有無・封筒の検査は今までどおり。
   */
  declarationNotCurrent?: import("./declaration-current").DeclarationNotCurrentMeta;
  /**
   * seller_retest_request の coverage L0: 購入時と同じ POST 本文。GET では無視。
   * undefined = 従来（operator / pay_skills / 空 JSON）。null = POST で本文を送らない。
   */
  sellerRetestPostBody?: string | null;
};

/**
 * 封筒の方言（§5「方言差は観測属性に持つ」）。v2 = PAYMENT-REQUIRED ヘッダ、
 * v1 = JSON ボディ、both = 両方、unpayable = 402 だがどちらにも封筒が無い。
 * 402 以外・到達不能のときは null（方言を語れない）。
 */
export type ProbeDialect = "v1" | "v2" | "both" | "unpayable" | "mpp";

export type ProbeResult = {
  method: string;
  verdict: "pass" | "fail" | "unverified";
  dialect: ProbeDialect | null;
  httpStatus: number | null;
  has402Challenge: boolean | null;
  acceptsValid: boolean | null;
  /** null = catalog declared no price → nothing to compare (skip ≠ fail). */
  priceConsistent: boolean | null;
  metadataConsistent: boolean | null;
  latencyMs: number | null;
  failReason: string | null;
  rawResponseMeta: Record<string, unknown> | null;
  /**
   * MPP（2026-09-17）: 壁が名乗った受取先（小文字）。directory は受取先を載せないので、
   * pass のときだけ呼び手（probe-runner）が pay_to IS NULL の行へ書く。x402 では常に null。
   */
  learnedPayTo?: string | null;
};

export type ProbeOptions = {
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  /**
   * §10 再検証（売り手異議・C4）。通常測定と別の経路で測る——UA と accept を変え、
   * rawResponseMeta.route に "recheck" を残す。egress が同一である事実は隠さない
   * （meta.route = "recheck_same_egress"）。
   */
  recheck?: boolean;
  /** raw_response_meta.protect を作る関数。試験だけが差し替える（投げてもプローブが続くことを確かめる）。 */
  protectMark?: (document: unknown) => ProtectMark | null;
};

// SSRF (2026-08-15 audit). resourceUrl is third-party input: it is whatever a
// seller declared to the public Bazaar catalog, copied verbatim into our DB.
// The production default fetch therefore refuses any target that is — or
// redirects to — a non-public address, so a listed
// `http://169.254.169.254/latest/meta-data/…` costs zero requests instead of
// being fetched on schedule with 500 bytes of the reply stored in
// x402_l0_probes.raw_response_meta. Tests inject their own fetchImpl and are
// exercising the parse/verdict logic, not the network policy — that has its
// own tests in tests/outbound-ssrf.test.ts.
const guardedFetch = createSafeFetchImpl();

// The streak gate and the public word for a delisted fail live in l0-verdict.ts.
// Re-exported so existing imports of this module keep working. /sellers must
// import the leaf, not this file: this file loads the payment lanes.
export { MIN_CONSECUTIVE_FAILS_TO_PUBLISH, publishedVerdict } from "./l0-verdict";

function classifyNetworkError(
  error: unknown,
): "dns" | "tls" | "timeout" | "network" | "unsafe_target" | "redirect_limit" {
  // The guard fired before (or between) sockets. `unresolvable` is reported as
  // `dns` because that is exactly what the unguarded fetch used to report for
  // the same catalog row — the reason code must not change meaning just
  // because the check moved earlier.
  if (error instanceof UnsafeTargetError) {
    if (error.reason === "unresolvable") return "dns";
    if (error.reason === "too_many_redirects") return "redirect_limit";
    return "unsafe_target";
  }
  if (error instanceof DOMException && error.name === "AbortError") return "timeout";
  // undici wraps the syscall error in TypeError.cause with a `code`.
  const cause = (error as { cause?: unknown })?.cause ?? error;
  const code = typeof cause === "object" && cause !== null ? String((cause as { code?: unknown }).code ?? "") : "";
  const msg = cause instanceof Error ? cause.message : "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "dns";
  if (code.startsWith("CERT_") || code.startsWith("ERR_TLS") || code === "DEPTH_ZERO_SELF_SIGNED_CERT" || /certificate|TLS|SSL/i.test(msg))
    return "tls";
  if (code === "UND_ERR_CONNECT_TIMEOUT" || code === "ETIMEDOUT") return "timeout";
  return "network";
}

/**
 * vet402-protect の拡張がある 402 だけ、その内容を短く控える。判定には使わない。
 * 読めない・形が違う・組み立てが投げた時は控えないだけで、プローブはそのまま続ける。
 */
function protectMarkFrom(read: () => string | null, make: (document: unknown) => ProtectMark | null): ProtectMark | null {
  try {
    const text = read();
    return text !== null && text.includes(PROTECT_EXTENSION) ? make(parseSellerJson(text)) : null;
  } catch {
    return null;
  }
}

/**
 * 402 の封筒を読む。§6.1「PAYMENT-REQUIRED または互換の支払い封筒がパース
 * できる」——ヘッダ（v2）とボディ（v1/v2）の両方を見る。旧実装はボディしか
 * 読まず、本番で 6,907 件の v2 の店を accepts_invalid と誤判定していた
 * （2026-09-02 実測・tests/l0-envelope-dialect.test.ts）。
 * パース本体は L1 と同じ parseChallenge（x402-payer.ts）を使い、L0 と L1 が
 * 別の封筒理解を持たないようにする。
 */
function parseEnvelope(
  headers: Headers,
  bodyText: string,
  makeProtectMark: (document: unknown) => ProtectMark | null = protectMarkOf,
): {
  accepts: EnvelopeAccept[] | null;
  dialect: ProbeDialect;
  source: "header" | "body" | "both" | "none";
  protect?: ProtectMark | null;
} {
  const fromHeader = parseChallenge({ headers, bodyText: "" }, { lenient: true });
  const fromBody = bodyText ? parseChallenge({ headers: new Headers(), bodyText }, { lenient: true }) : null;
  const h = fromHeader && fromHeader.accepts.length > 0 ? fromHeader : null;
  const b = fromBody && fromBody.accepts.length > 0 ? fromBody : null;
  // 控えは、accepts を採った側の文書から作る（両方ある時はヘッダ）。
  const protect = h
    ? protectMarkFrom(() => Buffer.from(headers.get("PAYMENT-REQUIRED") ?? "", "base64").toString("utf8"), makeProtectMark)
    : b
      ? protectMarkFrom(() => bodyText, makeProtectMark)
      : null;
  if (h && b) return { accepts: h.accepts, dialect: "both", source: "both", protect };
  if (h) return { accepts: h.accepts, dialect: "v2", source: "header", protect };
  if (b) return { accepts: b.accepts, dialect: b.x402Version === 2 ? "v2" : "v1", source: "body", protect };
  return { accepts: null, dialect: "unpayable", source: "none" };
}

/**
 * 封筒が読めなかった理由を、記録できる範囲で具体にする（2026-09-29 監査 5 周目）。
 * 以前は accepts_invalid の一語だけで、売り手にも第三者にも「どの項目がどう不正か」が分からなかった。
 * 判定には使わない（判定は parseEnvelope の結果だけ）。値は公開頁の 1 行説明と方法論の表に出る。
 *
 *   header: PAYMENT-REQUIRED ヘッダ（v2）の状態  absent | not_base64_json | no_accepts_array | accepts_empty | accepts_unusable
 *   body:   本文（v1/v2）の状態                empty | not_json | no_accepts_array | accepts_empty | accepts_unusable
 *   missing: 本文（無ければヘッダ）の先頭の accept に欠けていた項目（amount|maxAmountRequired・payTo・asset）
 */
export type EnvelopeDiagnosis = {
  header: "absent" | "not_base64_json" | "no_accepts_array" | "accepts_empty" | "accepts_unusable" | "ok";
  body: "empty" | "not_json" | "no_accepts_array" | "accepts_empty" | "accepts_unusable" | "ok";
  missing?: string[];
};

function acceptMissing(raw: unknown): string[] {
  const rec = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
  if (!rec) return ["accept is not an object"];
  const miss: string[] = [];
  if (typeof rec.amount !== "string" && typeof rec.maxAmountRequired !== "string") miss.push("amount");
  if (typeof rec.payTo !== "string" && typeof rec.recipient !== "string") miss.push("payTo");
  if (typeof rec.asset !== "string") miss.push("asset");
  return miss;
}

function diagnoseCandidate(value: unknown): { state: "no_accepts_array" | "accepts_empty" | "accepts_unusable" | "ok"; missing?: string[] } {
  const rec = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  if (!rec || !Array.isArray(rec.accepts)) return { state: "no_accepts_array" };
  if (rec.accepts.length === 0) return { state: "accepts_empty" };
  const missing = acceptMissing(rec.accepts[0]);
  return missing.length > 0 ? { state: "accepts_unusable", missing } : { state: "ok" };
}

export function diagnoseEnvelope(headers: Headers, bodyText: string): EnvelopeDiagnosis {
  let header: EnvelopeDiagnosis["header"] = "absent";
  let headerMissing: string[] | undefined;
  const h = headers.get("PAYMENT-REQUIRED");
  if (h) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(h, "base64").toString("utf8"));
    } catch {
      header = "not_base64_json";
    }
    if (header !== "not_base64_json") {
      const d = diagnoseCandidate(decoded);
      header = d.state;
      headerMissing = d.missing;
    }
  }
  let body: EnvelopeDiagnosis["body"] = "empty";
  let bodyMissing: string[] | undefined;
  if (bodyText.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      body = "not_json";
    }
    if (body !== "not_json") {
      const d = diagnoseCandidate(parsed);
      body = d.state;
      bodyMissing = d.missing;
    }
  }
  const missing = bodyMissing ?? headerMissing;
  return { header, body, ...(missing ? { missing } : {}) };
}

/** 突き合わせに使った 402 側の値（先頭 4 件）。price/metadata の不一致の説明に使う。 */
function offeredSummary(accepts: readonly EnvelopeAccept[]) {
  return accepts.slice(0, 4).map((a) => ({ amount: String(a.amount), asset: a.asset, network: toCaip2(a.network) ?? a.network, payTo: a.payTo }));
}

const lower = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v.toLowerCase() : null);

/** EVM の 0x だけ大小を無視する。Solana・Stellar など base58 は字のまま比べる。 */
function payToEqual(declared: string, offered: string): boolean {
  if (/^0x/i.test(declared) && /^0x/i.test(offered)) return declared.toLowerCase() === offered.toLowerCase();
  return declared === offered;
}

export async function probeEndpoint(
  target: ProbeTarget,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const { fetchImpl = guardedFetch, timeoutMs = 10_000 } = options;

  // §6.1: 「GET および、掲載が POST のみなら POST」。宣言が無い Resource は GET で
  // 測る。2026-08 までは「推測しない」として unverified にしていたが、仕様 §17
  // （食い違えば実装を直す）に従い GET を既定にした。本番の該当は active 2 件。
  const method = (target.method || "GET").toUpperCase();
  const UA = options.recheck
    ? "vet402-observatory-l0-recheck/1.0 (+https://vet402.com/observatory/methodology)"
    : "vet402-observatory-l0/1.0 (+https://vet402.com/observatory/methodology)";

  // 2026-09-02 監査 A1（オーナー決定）: `/v1/entreprise/:siren` のような未置換の
  // パスパラメータを持つ URL には**要求を出さない**。実値を知らない我々には正しい
  // リクエストを作れず、返ってくる 400/404 は売り手の不履行ではない。行は残す
  // （履歴に「測らなかった理由」が要る）が、判定は unverified、理由は path_template。
  // 通常測定・異議の再測定・demo のどの経路もここを通る。
  if (isPathTemplate(target.resourceUrl)) {
    return {
      method,
      verdict: "unverified",
      dialect: null,
      httpStatus: null,
      has402Challenge: null,
      acceptsValid: null,
      priceConsistent: null,
      metadataConsistent: null,
      latencyMs: null,
      failReason: PATH_TEMPLATE_REASON,
      rawResponseMeta: { error: PATH_TEMPLATE_REASON, client: UA, method, ...(options.recheck ? { route: "recheck_same_egress" } : {}) },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  const ACCEPT = options.recheck ? "*/*" : "application/json";
  // MPP を期待する endpoint（出どころ mpp_directory、または network が Tempo）。
  const expectMpp = target.source === MPP_DIRECTORY_SOURCE || toCaip2(target.network) === TEMPO_MAINNET_CAIP2;
  const baseHeaders: Record<string, string> = {
    accept: ACCEPT,
    "user-agent": UA,
    // MPP の壁は Accept-Payment を見て challenge を出す（govlaws 実測 2026-09-17: 無いと 200 の HTML）。
    ...(expectMpp ? { "accept-payment": MPP_ACCEPT_PAYMENT } : {}),
  };
  // vet402 が自分で足した出品（operator-listings.ts）の例の本文。他の出どころ・例の無い行は null（従来どおり `{}`）。
  const operatorExample = method === "POST" && target.source === OPERATOR_SOURCE ? operatorExampleBody(target.resourceUrl) : null;
  const paySkillsExample = method === "POST" && target.source === PAY_SKILLS_SOURCE ? paySkillsExampleBody(target.resourceUrl) : null;
  const sellerRetestBody =
    method === "POST" && target.sellerRetestPostBody !== undefined ? target.sellerRetestPostBody : undefined;
  const requestInit = (body: string | null): RequestInit => ({
    method,
    signal: controller.signal,
    // The guarded default follows redirects itself, re-checking each hop
    // (safe-fetch.ts); it overrides this to "manual" so the platform cannot
    // follow one for us. Left declared for an injected fetchImpl.
    redirect: "follow",
    headers: body !== null ? { ...baseHeaders, "content-type": "application/json" } : baseHeaders,
    ...(body !== null ? { body } : {}),
  });

  let response: Response;
  try {
    // Empty JSON body on POST: the x402 wall answers 402 before the handler
    // parses anything, so this cannot trigger work on a compliant server.
    // 例外（2026-11-22 オーナー承認 22:10）: vet402 が自分で足した行（source = 'operator'）の POST だけ、一覧の例の本文を送る。
    const postBody =
      method === "POST"
        ? sellerRetestBody !== undefined
          ? sellerRetestBody
          : (operatorExample ?? paySkillsExample ?? "{}")
        : null;
    response = await fetchImpl(target.resourceUrl, requestInit(postBody));
  } catch (error) {
    const reason = classifyNetworkError(error);
    clearTimeout(timer);
    // §6.1: 到達不能（DNS・タイムアウト・接続拒否）は fail。TLS エラーと、我々が
    // 接触を拒んだ対象（unsafe_target）は判定不能 → unverified。「証明が無い」と
    // 「死んでいる」を混ぜない。
    const undecidable = reason === "unsafe_target" || reason === "tls";
    return {
      method,
      verdict: undecidable ? "unverified" : "fail",
      dialect: null,
      httpStatus: null,
      // `false` would assert we looked and saw no wall; on a refused target we
      // never looked.
      has402Challenge: reason === "unsafe_target" ? null : false,
      acceptsValid: null,
      priceConsistent: null,
      metadataConsistent: null,
      latencyMs: Date.now() - startedAt,
      failReason: reason,
      rawResponseMeta: { error: reason, client: UA, method },
    };
  }

  const latencyMs = Date.now() - startedAt;
  // 2026-08-22 監査: 本文は上限バイトで打ち切って読む（全部読んでから
  // slice すると上限が何も守らない）。abort タイマーも本文読み取りが
  // 終わるまで張ったままにする——AbortController はヘッダまでしか効かない
  // ので、先に解除すると遅いボディ送出を無制限に待てる（l1-runner と同じ欠陥）。
  // 上限＋1 バイトまで読む。切れたかは次のどちらか。生バイトが上限を超える、または
  // 復号後の UTF-8 長が上限を超える（欠けた末尾は U+FFFD の 3 バイトになる）。
  // 後者は、読み切れた不正な末尾を以前から unverified にしていた道で、ここは変えない。
  let bodyRead;
  try {
    bodyRead = await readBodyCappedDetailed(response, L0_BODY_CAP_BYTES + 1);
  } finally {
    clearTimeout(timer);
  }
  const bodyReadError = bodyRead.error !== null;
  const bodyTruncated =
    bodyRead.bytes > L0_BODY_CAP_BYTES ||
    Buffer.byteLength(bodyRead.text, "utf8") > L0_BODY_CAP_BYTES;
  const bodyText = bodyRead.text.slice(0, L0_BODY_CAP_BYTES);
  const bodyEnvelopeIncomplete = bodyTruncated || bodyReadError;
  const meta: Record<string, unknown> = {
    status: response.status,
    contentType: response.headers.get("content-type"),
    server: response.headers.get("server"),
    // 売り手の本文の先頭。資格情報の形の接続文字列が入ることがあるので、先に伏せてから切る（境目で切れた seed を残さない）。
    // 判定は本文全部で行う。
    bodyHead: redactCredentials(bodyText).slice(0, 500),
    // 2026-09-29: 読んだ本文の大きさ（上限で切ったかどうか）。accepts_invalid の説明に使う。
    bodyBytes: Math.min(bodyRead.bytes, L0_BODY_CAP_BYTES),
    ...(bodyTruncated ? { bodyTruncated: true } : {}),
    ...(bodyReadError ? { bodyReadError: true } : {}),
    client: UA,
    method,
    ...(operatorExample !== null ? { requestBody: "operator_example" } : {}),
    ...(options.recheck ? { route: "recheck_same_egress" } : {}),
  };
  const resourceDescription = response.status === 402 ? resourceDescriptionFrom402({ bodyText, headers: response.headers }) : undefined;
  if (resourceDescription !== undefined) meta.resourceDescription = resourceDescription;

  if (response.status === 429) {
    // レート制限は「判定不能」であって「機械が払える 402 ではない」ではない（§6.1）。
    return {
      method,
      verdict: "unverified",
      dialect: null,
      httpStatus: 429,
      has402Challenge: null,
      acceptsValid: null,
      priceConsistent: null,
      metadataConsistent: null,
      latencyMs,
      failReason: "rate_limited",
      rawResponseMeta: meta,
    };
  }

  // MPP（2026-09-17）: MPP を期待する endpoint が challenge 無しの 400/422 を返した。壁は支払いを
  // 求める前に要求の形を検証した（本番の初回 L0 で 477 件）。vet402 は要求の本文を推測して
  // 送らないので、この endpoint は測れていない——再試行せず unverified(request_shape)。
  // path_template と同じ原則（我々が正しく組めない要求の 4xx は売り手の不履行ではない）。
  // x402 の出どころは従来どおり no_402 の fail。判定はこの関数の中で完結するので、通常測定・
  // 異議の再測定・demo・公開キューのどの経路でも同じ結果になる。
  //
  // 2026-09-29 監査 5 周目: x402 の出どころでも、**未払いの POST**（本文は空の `{}`）への 400/422 は
  // 同じ扱いにする。L1 は「宣言入力を送らなかった失敗は数えない」（inconclusive）ので、L0 だけが
  // 同じ事実を売り手の fail にしていた（jpverify・grov.fun 等）。宣言の本文を組んで送る案は採らない:
  // 2026-09-18 の独立レビューのとおり、ハンドラが受理する本文は、壁が支払いを求めなければ売り手の
  // 処理（sign-up・SMS など）を実行させうる。L0 は 1 要求・副作用なしのまま測れなかったと書く。
  // 2026-11-22 例外（オーナー承認 22:10）: source = 'operator' の POST だけ一覧の例の本文（公開プロフィールの読み取り）を送る。400/422 なら同じく unverified（売り手の fail にしない）。
  // GET への 400/422 は従来どおり no_402 の fail（GET は本文を持たず、壁は問い合わせの前に立つ）。
  // 支払いの challenge（WWW-Authenticate: Payment / PAYMENT-REQUIRED）を載せた 400 は壁が支払いを
  // 名乗っているので、この扱いに入れない。
  const requestShapeCandidate = expectMpp || method === "POST";
  if (
    requestShapeCandidate &&
    REQUEST_SHAPE_HTTP.has(response.status) &&
    !response.headers.get("www-authenticate") &&
    !response.headers.get("payment-required")
  ) {
    return {
      method,
      verdict: "unverified",
      dialect: null,
      httpStatus: response.status,
      has402Challenge: null,
      acceptsValid: null,
      priceConsistent: null,
      metadataConsistent: null,
      latencyMs,
      failReason: REQUEST_SHAPE_REASON,
      rawResponseMeta: {
        ...meta,
        detail: expectMpp
          ? "the wall validated the shape of the request before asking for payment; vet402 does not guess a request body, so this endpoint has not been measured"
          : sellerRetestBody !== undefined
            ? "the unpaid POST carried the body from the seller re-measure request list and the endpoint rejected the input before asking for payment, so this endpoint has not been measured"
            : operatorExample !== null
              ? "the unpaid POST carried the example body from vet402's own list and the endpoint rejected the input before asking for payment, so this endpoint has not been measured"
              : "the unpaid POST carried an empty JSON body and the endpoint rejected the input before asking for payment; vet402 does not guess a request body, so this endpoint has not been measured",
      },
    };
  }

  if (response.status !== 402) {
    // 200 で本編を返すのも、401/403 で鍵を要求するのも「機械が払える 402」ではない。
    return {
      method,
      verdict: "fail",
      dialect: null,
      httpStatus: response.status,
      has402Challenge: false,
      acceptsValid: null,
      priceConsistent: null,
      metadataConsistent: null,
      latencyMs,
      failReason: "no_402",
      rawResponseMeta: meta,
    };
  }

  // MPP（Tempo）の壁は WWW-Authenticate: Payment … に載る（2026-09-17）。
  // MPP 分岐に入るのは **MPP を期待する endpoint**（出どころ mpp_directory、または network が
  // Tempo）だけ（2026-09-17 独立レビュー #3）。それ以外の出どころ（Bazaar 等）は従来どおり
  // x402 の封筒を読み、Payment ヘッダは meta.mpp に観測として残すだけ——判定も方言も変えない。
  // MPP を期待する endpoint に x402 の封筒しか無ければ pass にしない（その壁は MPP の client には払えない）。
  const mppChallenges = (await parseMppChallengesFromHeaders(response.headers)).challenges.filter(
    (c) => c.method === "tempo" && c.intent === "charge",
  );
  const mppAccepts = expectMpp ? mppChallenges.map(mppChallengeToAccept).filter((a): a is NonNullable<typeof a> => a !== null) : [];
  const envelope =
    expectMpp && mppChallenges.length > 0
      ? {
          accepts: mppAccepts.length > 0 ? mppAccepts : null,
          dialect: "mpp" as const,
          source: "www-authenticate" as const,
        }
      : expectMpp
        ? // MPP を期待する endpoint に Payment challenge が無い。x402 の封筒が在れば「その壁は x402 を
          // 話す」と観測し（方言はその封筒のもの）、理由は no_mpp_challenge——売り手が MPP の
          // directory に載せながら MPP の client には払えない壁を出している所見（nansen 実測 2026-09-17）。
          // 封筒も無ければ従来どおり accepts_invalid / unpayable。
          (() => {
            const x402 = parseEnvelope(response.headers, bodyText);
            return { ...x402, accepts: null, x402Envelope: x402.accepts !== null };
          })()
        : parseEnvelope(response.headers, bodyText, options.protectMark);
  meta.dialect = envelope.dialect;
  meta.envelopeSource = envelope.source;
  if (mppChallenges.length > 0) {
    meta.mpp = mppChallenges.slice(0, 4).map((c) => ({
      id: c.id,
      realm: c.realm,
      chainId: c.request?.methodDetails.chainId ?? null,
      currency: c.request?.currency ?? null,
      amount: c.request?.amount ?? null,
      recipient: c.request?.recipient ?? null,
      expires: c.expires,
    }));
  } else if (expectMpp) {
    meta.note = "MPP endpoint answered 402 without a Payment challenge (an x402 envelope is not payable by an MPP client)";
  }
  const accepts = envelope.accepts;
  if (!accepts) {
    const x402Only = "x402Envelope" in envelope && envelope.x402Envelope === true;
    if (!x402Only && envelope.dialect !== "mpp") meta.envelope = diagnoseEnvelope(response.headers, bodyText);
    // 2026-09-29: 本文が上限を超えて切れ、封筒がどこからも読めなかった。壊れているのか読み切って
    // いないのかを区別できないので、売り手の fail にしない。
    if (bodyEnvelopeIncomplete && !x402Only && envelope.dialect !== "mpp") {
      const failReason = bodyReadError ? BODY_READ_ERROR_REASON : BODY_OVER_CAP_REASON;
      return {
        method,
        verdict: "unverified",
        dialect: null,
        httpStatus: 402,
        has402Challenge: true,
        acceptsValid: null,
        priceConsistent: null,
        metadataConsistent: null,
        latencyMs,
        failReason,
        rawResponseMeta: {
          ...meta,
          detail: bodyReadError
            ? "the 402 body read stopped before the envelope was read in full and no PAYMENT-REQUIRED header was readable, so the envelope was not measured"
            : `the 402 body is larger than the ${L0_BODY_CAP_BYTES} bytes vet402 reads and no PAYMENT-REQUIRED header was readable, so the envelope was not read in full`,
        },
      };
    }
    return {
      method,
      verdict: "fail",
      // MPP の challenge はあるが払える形（address の受取先）が無い → 方言は mpp のまま残す。
      // x402 の封筒だけの MPP endpoint → 観測した封筒の方言（v1/v2/both）で残す。
      dialect: envelope.dialect === "mpp" ? "mpp" : x402Only ? envelope.dialect : "unpayable",
      httpStatus: 402,
      has402Challenge: true,
      // no_mpp_challenge: MPP の accepts は 1 つも無い。x402 の封筒が読めたことは dialect と meta に
      // 残し、acceptsValid は「判定していない」の null（x402 の accepts を MPP の合否に数えない）。
      acceptsValid: x402Only ? null : false,
      priceConsistent: null,
      metadataConsistent: null,
      latencyMs,
      failReason: x402Only ? "no_mpp_challenge" : "accepts_invalid",
      rawResponseMeta: meta,
    };
  }
  const dialect = envelope.dialect;
  if ("protect" in envelope && envelope.protect) meta.protect = envelope.protect;

  // Cross-check the live challenge against the catalog declaration. The
  // challenge may carry several accepts; we look for ANY that matches. A
  // declaration the catalog never made is not checkable → null (skip ≠ fail).
  if (target.declarationNotCurrent) {
    meta.declarationNotCurrent = target.declarationNotCurrent;
  }
  const skipDeclarationCrossCheck = target.declarationNotCurrent != null;
  const declaredPrice = !skipDeclarationCrossCheck && (target.priceAmount !== null || target.priceAsset !== null);
  const declaredMeta = target.payTo !== null || target.network !== null;
  const declaredNetwork = toCaip2(target.network);

  // 宣言額「以下」は一致（2026-12-06・price-at-or-below.ts）。同じ資産・同じ網で 0 < 壁の額 ≤ 宣言額なら、買い手は
  // 見た額より多く払わないので price_mismatch にしない（L1 の各 payer と同じ述語）。Hedera の HBAR（2026-11-27 の
  // hbarRepriced: 売り手が USD から毎回 tinybar を計算し直す）はこの規則の特例だったので、ここへ畳んだ。
  // 宣言より高い額・資産違い・網違い・0 は今までどおり price_mismatch。
  const priceExact = (a: { amount: unknown; asset: string }): boolean =>
    (target.priceAmount === null || String(a.amount) === target.priceAmount) &&
    (target.priceAsset === null || lower(a.asset) === lower(target.priceAsset));
  const priceMatches = (a: { amount: unknown; asset: string; network: string }): boolean =>
    priceExact(a) ||
    offeredAtOrBelowListing({
      declaredAmount: target.priceAmount,
      declaredAsset: target.priceAsset,
      declaredNetwork,
      offeredAmount: a.amount,
      offeredAsset: a.asset,
      offeredNetwork: a.network,
    });
  const priceConsistent = declaredPrice ? accepts.some(priceMatches) : null;
  // 宣言額以下で一致と読んだ（完全一致の accept が 1 件も無い）とき。Hedera の再計算もここに入る。
  const priceAtOrBelowOnly = priceConsistent === true && !accepts.some(priceExact);

  const metadataConsistent = declaredMeta
    ? accepts.some(
        (a) =>
          // 両辺を lower して比較する。カタログ側は 2026-08-20 まで全小文字
          // 保存（片側lowerで一致していた）、以降は base58 の原文保存なので、
          // 片側だけ lower すると Solana 行が全て偽の metadata_mismatch になる
          // （このズレは l1-runner の Solana 統合テストが実際に検出した）。
          // 大文字小文字はここでは同一性の情報として使わない——payTo の
          // 「どの口座か」は base58 の文字列全体が既に一意に定める。
          // network は両辺を CAIP-2 に寄せて比べる（カタログに v1 スラグが残る）。
          (target.payTo === null || payToEqual(target.payTo, a.payTo)) &&
          (declaredNetwork === null || toCaip2(a.network) === declaredNetwork),
      )
    : null;

  // 2026-09-29: 不一致のときは、何と何を比べたかを残す（公開頁の 1 行説明に出す）。
  // 2026-12-06: 宣言額以下で一致と読んだ行（priceAtOrBelowOnly）にも残す。残さないと、declared と offered の額で
  // 掲載と実際の価格のずれを数える公開頁で「安い」が「掲載どおり」に化ける。完全一致の行は今までどおり残さない。
  if (priceConsistent === false || metadataConsistent === false || priceAtOrBelowOnly) {
    if (priceAtOrBelowOnly) meta.priceMatch = "at_or_below_listing";
    meta.declared = {
      amount: target.priceAmount,
      asset: target.priceAsset,
      network: declaredNetwork ?? target.network,
      payTo: target.payTo,
    };
    meta.offered = offeredSummary(accepts);
  }

  if (priceConsistent === false) {
    return {
      method,
      verdict: "fail",
      dialect,
      httpStatus: 402,
      has402Challenge: true,
      acceptsValid: true,
      priceConsistent,
      metadataConsistent,
      latencyMs,
      failReason: "price_mismatch",
      rawResponseMeta: meta,
    };
  }
  if (skipDeclarationCrossCheck && declaredMeta && metadataConsistent === false) {
    meta.declared = {
      amount: target.priceAmount,
      asset: target.priceAsset,
      network: declaredNetwork ?? target.network,
      payTo: target.payTo,
    };
    meta.offered = offeredSummary(accepts);
    return {
      method,
      verdict: "unverified",
      dialect,
      httpStatus: 402,
      has402Challenge: true,
      acceptsValid: true,
      priceConsistent: null,
      metadataConsistent: null,
      latencyMs,
      failReason: STALE_DECLARATION_REASON,
      rawResponseMeta: meta,
    };
  }
  if (metadataConsistent === false) {
    return {
      method,
      verdict: "fail",
      dialect,
      httpStatus: 402,
      has402Challenge: true,
      acceptsValid: true,
      priceConsistent,
      metadataConsistent,
      latencyMs,
      failReason: "metadata_mismatch",
      rawResponseMeta: meta,
    };
  }

  // MPP: 宣言と一致した challenge の受取先を学習させる（宣言があればそれと一致するものだけ）。
  let learnedPayTo: string | null = null;
  if (dialect === "mpp") {
    const matched = accepts.find(
      (a) =>
        priceMatches(a) &&
        (target.payTo === null || lower(a.payTo) === lower(target.payTo)) &&
        (declaredNetwork === null || toCaip2(a.network) === declaredNetwork),
    );
    learnedPayTo = matched ? matched.payTo.toLowerCase() : null;
  }

  // 一致した accept の受取先と額を残す。次の pass と比べて、受取先と価格の変化を知らせる（endpoint-events.ts）。
  // 掲載と同じ額の accept を先に見る。候補が2通り以上あるときは、並び順で選ばず、控えない。
  const onListing = accepts.filter(
    (a) =>
      priceMatches(a) &&
      (target.payTo === null || payToEqual(target.payTo, a.payTo)) &&
      (declaredNetwork === null || toCaip2(a.network) === declaredNetwork),
  );
  const exact = onListing.filter(priceExact);
  const candidates = exact.length > 0 ? exact : onListing;
  const sameTerms = (a: (typeof accepts)[number], b: (typeof accepts)[number]): boolean =>
    payToEqual(a.payTo, b.payTo) &&
    lower(a.asset) === lower(b.asset) &&
    String(a.amount) === String(b.amount) &&
    toCaip2(a.network) === toCaip2(b.network);
  const matchedAccept = candidates[0];
  if (matchedAccept) meta.matched = candidates.every((a) => sameTerms(a, matchedAccept)) ? offeredSummary([matchedAccept])[0] : null;

  return {
    method,
    verdict: "pass",
    dialect,
    httpStatus: 402,
    has402Challenge: true,
    acceptsValid: true,
    priceConsistent,
    metadataConsistent,
    latencyMs,
    failReason: null,
    rawResponseMeta: meta,
    learnedPayTo,
  };
}
