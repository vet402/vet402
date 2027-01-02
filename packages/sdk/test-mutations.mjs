#!/usr/bin/env node
/**
 * **偽の緑を作らない。変異で確かめる。**
 *
 * 「テストが緑」は「テストが規則を守っている」を意味しない。ここでは
 * `payOrRefuse` と `readSubgraphReceipts` の関門を**1つずつわざと壊してから、
 * 赤くなるかを見る**。赤くならない変異（SURVIVED）があれば、その規則は
 * 検査されていないので、テストを足す。**この表を出す側では直さない**——
 * 生き残りは「発見」として報告し、消さない。
 *
 *   npm run mutations        # = node test-mutations.mjs
 *
 * 構造は `examples/ethonline-2026-ab/test-mutations.mjs` と同じ:
 *   - 走らせる前に「今が緑であること」を確かめ、緑でなければ何も変異させない
 *   - 変異はソースを**その場で**書き換え、必ず元へ戻す（finally）
 *   - 復元後に緑を再確認し、`MUTANT` マーカーが src に残っていないことを確かめる
 *   - SURVIVED が1つでもあれば exit 1
 *
 * 各変異は `/* MUTANT *\/` を含む文字列に置き換えるので、復元漏れは
 * `grep -rn MUTANT src` で機械的に見つかる。
 *
 * テストは dist から読む（package.json の `test`）ので、変異ごとに tsc を通す。
 * 1 変異 ≈ tsc 0.7s + node --test 0.3s。
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run, RUN_TIMEOUT_MS } from "./test-mutations-runner.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PAY = "src/pay-or-refuse.ts";
// 2026-11-27 F7: 402 と判定の照合（matchDeclaredPayTerms）は pay-or-refuse.ts から terms-match.ts へ中身を変えずに移した。M51〜M59 の錨はこちらにある。
const TERMS = "src/terms-match.ts";
const SUB = "src/subgraph-evidence.ts";
const X402 = "src/x402-pay.ts";
const SVM = "src/svm-pay.ts";
/** 判定語と品質欄の読み方（2 経路の共有規則）。 */
const VERDICT = "src/verdict-shape.ts";
/** 2つの網の守り（cross-network-guard.test.mjs）。 */
/** その変異を落とす試験。`tests` を持つ変異はこれだけを回す（落とす試験がここに無ければ SURVIVED になる）。持たない変異は全部を回す。 */
const TWO_CHAINS = ["test/cross-network-guard.test.mjs", "test/cross-network-open-door.test.mjs", "test/base-parity.test.mjs"];
const ONE_WRITER = ["test/journal-once.test.mjs"];
const GUARD = "src/payment-guard.ts";
const CHAIN = "src/chain-profile.ts";
const JOURNAL = "src/safe-pay-journal.ts";
const FILE_JOURNAL = "src/file-payment-journal.ts";
const SPEND = "src/spend-ledger.ts";
const JOB = "src/find-buy-job.ts";
const PAY_FN = "src/pay.ts";
const SAFE = "src/safe-pay.ts";
const FIND_BUY = "src/find-and-buy.ts";
/** 壊れた形の表（テスト側の資産）。表を痩せさせる変異も殺せることを見る。 */
const SHAPES = "test/_shapes.mjs";

/**
 * `find` は**ちょうど1回**出現する行でなければならない（0 回は stale、2 回以上は
 * 意図しない場所を壊す）。複数箇所を同時に壊す変異は `edits: [{find, replace}]`。
 * 全部の `replace` に `MUTANT` を含める——復元漏れの検出はこの語に頼る。
 */
const MUTATIONS = [
  // ---- §3.2.1 免除の境界（WARN は意見、BLOCK は遮断）----
  {
    id: "M01",
    what: "BLOCK を requireVet402Allow:false で通す（/decision 経路）",
    rule: "§3.2.1 BLOCK は免除の対象外（J10a）",
    file: PAY,
    find: "    if (isBlockVerdict(decision.recommendation)) {",
    replace: "    if (/* MUTANT */ requireVet402Allow && isBlockVerdict(decision.recommendation)) {",
  },
  {
    id: "M02",
    what: "BLOCK を requireVet402Allow:false で通す（404・受取人スコア経路）",
    rule: "§3.2.1 BLOCK は免除の対象外（J10b）",
    file: PAY,
    find: "    if (isBlockVerdict(payeeScore?.recommendation)) {",
    replace: "    if (/* MUTANT */ requireVet402Allow && isBlockVerdict(payeeScore?.recommendation)) {",
  },
  {
    id: "M03",
    what: "degraded を requireVet402Allow:false で通す（/decision 経路）",
    rule: "J7 測れなかったことと ALLOW でないことは別",
    file: PAY,
    find: "    if (scoreQualityDefect(decision) !== null) {",
    replace: "    if (/* MUTANT */ requireVet402Allow && scoreQualityDefect(decision) !== null) {",
  },
  {
    id: "M04",
    what: "degraded / signalsUnavailable を requireVet402Allow:false で通す（404 経路）",
    rule: "J7 の 404 側（免除は判定の中身だけ）",
    file: PAY,
    find: "    if (scoreQualityDefect(payeeScore) !== null) {",
    replace: "    if (/* MUTANT */ requireVet402Allow && scoreQualityDefect(payeeScore) !== null) {",
  },
  // ---- 証拠の床 ----
  {
    id: "M05",
    what: "subgraph の床の比較を反転（< → >）",
    rule: "C11 minSubgraphReceipts 未達で拒否",
    file: PAY,
    find: "    if (subgraph.receipts < policy.minSubgraphReceipts) {",
    replace: "    if (/* MUTANT */ subgraph.receipts > policy.minSubgraphReceipts) {",
  },
  {
    id: "M06",
    what: "subgraph の床の境界を1つずらす（< → <=・ちょうど床の値を拒否）",
    rule: "床は「以上」で通す（境界値）",
    file: PAY,
    find: "    if (subgraph.receipts < policy.minSubgraphReceipts) {",
    replace: "    if (/* MUTANT */ subgraph.receipts <= policy.minSubgraphReceipts) {",
  },
  {
    id: "M07",
    what: "minL1Deliveries の床を外す（常に満たす）",
    rule: "C10 minL1Deliveries 未達で拒否",
    file: PAY,
    find: "    if (delivered < policy.minL1Deliveries) {",
    replace: "    if (/* MUTANT */ delivered < 0) {",
  },
  {
    id: "M08",
    what: "requireVet402Allow:false ＋ evidence 無しを invalid_policy にしない",
    rule: "§3.2 判定を外すなら代わりを置け（J2a）",
    file: PAY,
    find: "  if (!policy || policy.requireVet402Allow !== false) return;",
    replace: "  if (!policy || policy.requireVet402Allow !== false || policy.evidence === undefined) return; /* MUTANT */",
  },
  {
    id: "M09",
    what: "0 の床を床として数える（> 0 → >= 0）",
    rule: "§3.2 0 の床は床ではない（J2c）",
    file: PAY,
    find: "  if (floors.some((floor) => typeof floor === \"number\" && floor > 0)) return;",
    replace: "  if (/* MUTANT */ floors.some((floor) => typeof floor === \"number\" && floor >= 0)) return;",
  },
  {
    id: "M19",
    what: "L1 の床に subgraph の件数を合算して当てる",
    rule: "D16 源をまたいで足さない（D16b）",
    file: PAY,
    find: '    const delivered = typeof nDelivered === "number" && Number.isInteger(nDelivered) && nDelivered >= 0 ? nDelivered : 0;',
    replace:
      '    const delivered = (typeof nDelivered === "number" && Number.isInteger(nDelivered) && nDelivered >= 0 ? nDelivered : 0) + (subgraph?.receipts ?? 0); /* MUTANT */',
  },
  {
    id: "M21",
    what: "source:subgraph を選んでも Graph を読まない（both のときだけ読む）",
    rule: "D13c subgraph を名指しされたのに読めていないなら払わない",
    file: PAY,
    find: '  if (wantedSource === "subgraph" || wantedSource === "both") {',
    replace: '  if (/* MUTANT */ wantedSource === "both") {',
  },
  // ---- /decision の本文の形（2026-09-07 第三者監査 A1 / A4 / 追加1）----
  {
    id: "M28",
    what: "200 の JSON が object でなくても判定として受ける（null/false/0/\"\" で ALLOW 検査が飛ぶ）",
    rule: "A1 判定本文は非 null の plain object だけ",
    file: PAY,
    find: "    } else if (!isPlainObject(body)) {\n      return refuse([\"evidence_unavailable\"], \"decision\");\n    } else {",
    replace: "    } else { /* MUTANT */",
  },
  {
    id: "M29",
    what: "読めなかった本文を {} として判定に通す（非 JSON の 200 が判定になる）",
    rule: "A4 読めなかった本文は evidence_unavailable",
    file: PAY,
    find: "    } catch {\n      body = null;\n    }",
    replace: "    } catch {\n      body = {}; /* MUTANT */\n    }",
  },
  {
    id: "M30",
    what: "/decision の品質検査を `degraded === true` だけに戻す（型検査も signalsUnavailable の申告も見ずに払う）",
    rule: "追加1 degraded は boolean でなければ止める ／ 2026-09-12 読めなかった信号の申告も「測れた」ではない",
    file: PAY,
    find: "    if (scoreQualityDefect(decision) !== null) {",
    replace: "    if (/* MUTANT */ decision.degraded === true) {",
  },
  // ---- 境界表（test/_shapes.mjs × test/boundary-shapes.test.mjs・2026-09-08）----
  {
    id: "M35",
    what: "n_delivered の整数検査を typeof number に戻す（JSON の 1e400 = Infinity が床 1 を満たして払う）",
    rule: "境界表 facts.l1.n_delivered は 0 以上の整数だけを件数と読む",
    file: PAY,
    find: '    const delivered = typeof nDelivered === "number" && Number.isInteger(nDelivered) && nDelivered >= 0 ? nDelivered : 0;',
    replace: '    const delivered = typeof nDelivered === "number" ? nDelivered : 0; /* MUTANT */',
  },
  {
    id: "M36",
    what: "recommendation の照合を String() で緩める（[\"ALLOW\"] や { toString } が ALLOW に読める）",
    rule: "境界表 recommendation は文字列 \"ALLOW\" との厳密一致だけ",
    file: PAY,
    find: '    if (decision.recommendation !== "ALLOW") {',
    replace: '    if (/* MUTANT */ String(decision.recommendation) !== "ALLOW") {',
  },
  {
    id: "M37",
    what: "subgraph の totalPayments を Number() で読む（\"0x10\" / \"1e4\" / \" 5 \" / true が床の上の数になる）",
    rule: "境界表 件数は 10 進整数の文字列か 0 以上の整数だけ",
    file: SUB,
    find: "  const receipts = isReceiptCount(rawTotal) ? Number(rawTotal) : NaN;",
    replace: "  const receipts = Number(rawTotal); /* MUTANT */",
  },
  {
    id: "M38",
    what: "ブロック高の整数・正の検査を外す（0 / -1 / 0.5 / Infinity が live の証跡になる）",
    rule: "境界表 _meta.block.number は正の整数だけ",
    file: SUB,
    find: '  if (typeof blockNumber !== "number" || !Number.isInteger(blockNumber) || blockNumber <= 0) return { ok: false, error: "graph_no_block_meta" };',
    replace: '  if (/* MUTANT */ typeof blockNumber !== "number") return { ok: false, error: "graph_no_block_meta" };',
  },
  {
    id: "M39",
    what: "売り手が名乗る maxTimeoutSeconds の上限（600 秒）を外す（20000 秒の認可に署名する）",
    rule: "境界表 認可の窓は 60〜600 秒（inert 欄でも署名に漏れない）",
    file: X402,
    find: "  return Math.min(Math.max(requested, MIN_AUTHORIZATION_WINDOW_SECONDS), MAX_AUTHORIZATION_WINDOW_SECONDS);",
    replace: "  return Math.max(requested, MIN_AUTHORIZATION_WINDOW_SECONDS); /* MUTANT */",
  },
  {
    id: "M40",
    what: "壊れた形の表を 1 行に減らす（面 × 形の掛け算が 1 列になる）",
    rule: "境界表 REQUIRED_SHAPE_IDS が全部居ること（表そのもののテスト）",
    file: SHAPES,
    find: "export const BROKEN_SHAPES = Object.freeze(ROWS.map((r) => Object.freeze(r)));",
    replace: "export const BROKEN_SHAPES = Object.freeze(ROWS.slice(0, 1).map((r) => Object.freeze(r))); /* MUTANT */",
  },
  // ---- カタログ外（I23）----
  {
    id: "M10",
    what: "/decision 404 を ALLOW 判定に化かす（受取人スコアを引かない）",
    rule: "I23 カタログ外は payTo と受取人スコアで判定する",
    file: PAY,
    find: "      } else {\n        uncatalogued = true;\n      }",
    replace:
      '      } else {\n        decision = { recommendation: "ALLOW", reason_codes: [], evidence: [] } as unknown as DecisionResult; /* MUTANT */\n      }',
  },
  // ---- 402 の照合（B）----
  {
    id: "M11",
    what: "payTo と payee の照合を外す（常に一致扱い）",
    rule: "A4 照合は payTo で行う（B-4）",
    file: PAY,
    find: "  if (!sameAddress(accept.payTo, payeeAddr)) {",
    replace: "  if (/* MUTANT */ !sameAddress(accept.payTo, accept.payTo)) {",
  },
  {
    id: "M12",
    what: "402 の amount 上限（金銭ゲート）を 1000 倍に緩める",
    rule: "金銭ゲートは署名の前・402 の金額で当てる",
    file: PAY,
    find: "  if (amountMicros > ceilingMicros) return [\"price_above_ceiling\"];",
    replace: "  if (/* MUTANT */ amountMicros > ceilingMicros * 1000n) return [\"price_above_ceiling\"];",
  },
  {
    id: "M31",
    what: "402 の amount の形の検査を外す（\"0x10\" / \"1e4\" / \" 20000 \" が Number で上限内に読めて署名へ進む）",
    rule: "A6 amount は 10 進の整数文字列だけ受理する",
    file: PAY,
    find: '  if (!isDecimalUnits(accept.amount)) return ["evidence_unavailable"];',
    replace: "  /* MUTANT: amount format check removed */",
  },
  {
    id: "M45",
    what: '金銭ゲートの amountMicros <= 0n を amountMicros < 0n に（402 の額 "0" が $0 認可の署名へ進む）',
    rule: "額 0 の accept は署名の前に落とす（2026-09-09 監査 A9 NEW2: 表に文字列 \"0\" が無く生き残った）",
    file: PAY,
    find: '  if (amountMicros <= 0n) return ["chain_or_asset_mismatch"];',
    replace: '  if (/* MUTANT */ amountMicros < 0n) return ["chain_or_asset_mismatch"];',
  },
  {
    id: "M32",
    what: "402 の額と呼び手の名乗り（amountUsd）の照合を外す（amountUsd 0.01 に $1 の 402 を上限内として払う）",
    rule: "A3 名乗りは上限とは別の関門（price_above_declared）",
    file: PAY,
    find: "  if (BigInt(accept.amount) > BigInt(Math.round(input.amountUsd * 10 ** USDC_DECIMALS))) {",
    replace: "  if (/* MUTANT */ false) {",
  },
  {
    id: "M33",
    what: "maxPerTxUsd の有限・正の検査を外す（NaN の上限で上限比較が全部通る）",
    rule: "A2 上限は Number.isFinite(x) && x > 0 でなければ throw",
    file: PAY,
    find: "  assertMaxPerTxUsd(input.policy?.maxPerTxUsd);",
    replace: "  /* MUTANT: maxPerTxUsd check removed */",
  },
  {
    id: "M34",
    what: "床の有限・非負の検査を外す（NaN の床は delivered < NaN が常に false で床にならない）",
    rule: "A2 床は Number.isFinite(x) && x >= 0 でなければ throw",
    file: PAY,
    find: '  assertFiniteFloor("minL1Deliveries", policy.minL1Deliveries);\n  assertFiniteFloor("minSubgraphReceipts", policy.minSubgraphReceipts);',
    replace: "  /* MUTANT: floor checks removed */",
  },
  {
    id: "M13",
    what: "呼び手が名乗った amountUsd の上限を 1000 倍に緩める",
    rule: "C9 上限は判定を引く前に当てる",
    file: PAY,
    find: "  if (input.amountUsd > maxPerTxUsd) {",
    replace: "  if (/* MUTANT */ input.amountUsd > maxPerTxUsd * 1000) {",
  },
  {
    id: "M20",
    what: "accepts の先頭だけを見る（並べ替えで結論が変わる）",
    rule: "K1 条件を満たす accept が先頭でなくても選ぶ",
    file: PAY,
    find: "  const eligible = normalized.filter((a) => isProtocolEligible(a, profile));",
    replace: "  const eligible = normalized.slice(0, 1).filter((a) => isProtocolEligible(a, profile)); /* MUTANT */",
  },
  // ---- 署名への到達（4層）----
  {
    id: "M14",
    what: "支払いモジュールの動的 import を ALLOW ブランチの外（関数冒頭）へ出す",
    rule: "第3層 拒否経路では支払い実装が評価すらされない",
    file: PAY,
    edits: [
      {
        find: '  const { executeX402Payment } = await import("./x402-pay.js");',
        replace: "  /* MUTANT: import hoisted */",
      },
      {
        find: "  const fetchFn = input.fetch;",
        replace: '  const fetchFn = input.fetch;\n  const { executeX402Payment } = await import("./x402-pay.js"); /* MUTANT */',
      },
    ],
  },
  {
    id: "M15",
    what: "拒否経路で signer のプロパティに触る",
    rule: "第1層 拒否のとき sign* への参照が 0（A1）",
    file: PAY,
    find: "  ): PayOrRefuseResult => ({\n    status: \"refused\",",
    replace: "  ): PayOrRefuseResult => (void input.account.signTypedData, /* MUTANT */ {\n    status: \"refused\",",
  },
  // ---- 署名後（E18・nonce 束縛）----
  {
    id: "M16",
    what: "settle 失敗のとき nonce を落とす",
    rule: "E18 何に署名したかは残す（監査の nonce 束縛）",
    file: PAY,
    find: "      nonce: paid.nonce ?? signedNonce,",
    replace: "      nonce: null, /* MUTANT */",
  },
  {
    id: "M17",
    what: "settle 失敗のとき signed:false と書く（署名を隠す）",
    rule: "E18 署名は実在する・隠さない",
    file: PAY,
    find: "      signed: paid.signed,\n      attested: false,",
    replace: "      signed: false, /* MUTANT */\n      attested: false,",
  },
  {
    id: "M26",
    what: "attest に authNonce を載せない",
    rule: "G-e attest は署名した nonce を載せる",
    file: PAY,
    find: "          authNonce: paid.nonce,",
    replace: "          authNonce: null, /* MUTANT */",
  },
  {
    id: "M27",
    what: "onSigned で nonce を控えない",
    rule: "署名の直後に nonce を確定させる（settle が throw しても残す）",
    file: PAY,
    // 0.7.1: onSigned が認可（receipt 用）も控えるようになったので、nonce を控える1行だけを壊す（壊す規則は同じ）。
    find: "    onSigned: async ({ nonce, authorization }) => {\n      signedNonce = nonce;\n",
    replace: "    onSigned: async ({ nonce, authorization }) => {\n      /* MUTANT: nonce not kept */\n",
  },
  {
    id: "M18",
    what: "呼び手の規則で通しても verdict_source を \"decision\" と書く",
    rule: "§3.2 黙って弱くならない（J3）",
    file: PAY,
    find: '    policyOverride ? "caller_policy" : uncatalogued ? "payee_score" : "decision";',
    replace: '    /* MUTANT */ uncatalogued ? "payee_score" : "decision";',
  },
  // ---- readSubgraphReceipts（S1〜S8）----
  {
    id: "M22",
    what: "_meta.block 無しを block 0 の成功に化かす",
    rule: "S3 live を読んだと言えないものを証拠にしない",
    file: SUB,
    edits: [
      {
        find: '  if (typeof blockNumber !== "number" || !Number.isInteger(blockNumber) || blockNumber <= 0) return { ok: false, error: "graph_no_block_meta" };',
        replace: '  const blockNumberOrZero = typeof blockNumber === "number" ? blockNumber : 0; /* MUTANT */',
      },
      { find: "      number: blockNumber,", replace: "      number: blockNumberOrZero, /* MUTANT */" },
    ],
  },
  {
    id: "M23",
    what: "GraphQL errors が1件なら無視して data を読む",
    rule: "S1 鍵無しの 200+errors は「読めなかった」",
    file: SUB,
    find: "  if (Array.isArray(envelope.errors) && envelope.errors.length > 0) {",
    replace: "  if (/* MUTANT */ Array.isArray(envelope.errors) && envelope.errors.length > 1) {",
  },
  {
    id: "M24",
    what: "エラー経路の鍵の無害化を外す",
    rule: "S7b error に鍵を出さない",
    file: SUB,
    find: "  return { ok: false, error: redactGraphKey(result.error, input.apiKey) };",
    replace: "  return { ok: false, error: result.error }; /* MUTANT */",
  },
  {
    id: "M25",
    what: "address の 0x40hex 検査を「文字列か」だけにする",
    rule: "S8 通信の前に呼び出し側エラー",
    file: SUB,
    find: '  if (typeof input.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(input.address.trim())) {',
    replace: '  if (/* MUTANT */ typeof input.address !== "string") {',
  },

  // ---- 判定語と品質欄の読み方（2026-09-08 の反証検査。共有規則を外すと 2 経路が同時に緩む）----
  {
    id: "M41",
    what: "判定語の trim を外す（`\" BLOCK \"` が BLOCK でなくなり免除経路へ落ちる）",
    rule: "N1/N2 判定語は前後の空白を落として読む",
    file: VERDICT,
    find: '  return String(value ?? "").trim().toUpperCase() === "BLOCK";',
    replace: '  return String(value ?? "").toUpperCase() === "BLOCK"; /* MUTANT */',
  },
  {
    id: "M42",
    what: 'degraded の型検査を外す（文字列 "true" / 数値 1 が === true を素通りする）',
    rule: "N5/N9 degraded は boolean でなければ「測れた」と言えない",
    file: VERDICT,
    find: '  if (typeof score.degraded !== "boolean" || score.degraded === true) return "degraded";',
    replace: '  if (score.degraded === true) return "degraded"; /* MUTANT */',
  },

  // ---- pin した deployment（2026-09-08）。「live を読んだ」と「その subgraph を読んだ」は別 ----
  {
    id: "M43",
    what: "pin と応答の deployment の突き合わせを外す（再デプロイで中身が別物でも払う）",
    rule: "S10/D18 pin が一致しない応答は証拠にしない",
    file: SUB,
    find: "    if (seenDeployment !== pinnedDeployment) {",
    replace: "    if (/* MUTANT */ false) {",
  },
  {
    id: "M44",
    what: "応答が deployment を名乗らないとき、pin を当てはめて「一致した」ことにする",
    rule: "S12 照合できなかったことを、照合できたことにしない",
    file: SUB,
    find: '    const seenDeployment = typeof returnedDeployment === "string" ? returnedDeployment.trim() : "";',
    replace: '    const seenDeployment = typeof returnedDeployment === "string" ? returnedDeployment.trim() : pinnedDeployment; /* MUTANT */',
  },

  // ---- 0.7.1: 判定語が読めないときは免除の下でも払わない（全経路）----
  {
    id: "M46",
    what: "判定語の検査を名前（ENS）経路だけに戻す（0.7.0 の穴: 名前なし＋免除＋判定語なしで払う）",
    rule: "K1/K7 免除が外すのは読めた判定だけ（/decision）",
    file: PAY,
    find: "    if ((ensGate !== null || !requireVet402Allow) && isUnknownVerdict(decision.recommendation)) {",
    replace: "    if (/* MUTANT */ ensGate !== null && isUnknownVerdict(decision.recommendation)) {",
  },
  {
    id: "M47",
    what: "受取人スコアの判定語の検査を外す（カタログ外＋免除＋判定語なしで払う）",
    rule: "K4 免除が外すのは読めた判定だけ（404 経路）",
    file: PAY,
    find: "    if (!requireVet402Allow && isUnknownVerdict(payeeScore?.recommendation)) {",
    replace: "    if (/* MUTANT */ false) {",
  },
  {
    id: "M48",
    what: "知らない語を既知の語として読む（欠けた語だけを止め、\"MAYBE\" は WARN と同じに通す）",
    rule: "K1/K8 既知の語は ALLOW・WARN・BLOCK だけ",
    file: VERDICT,
    find: '  return typeof value !== "string" || !KNOWN_VERDICTS.has(value.trim().toUpperCase());',
    replace: '  return typeof value !== "string"; /* MUTANT */',
  },
  // ---- 0.7.1: 再試行の前に確かめる値・名乗り ----
  {
    id: "M49",
    what: "署名した EIP-3009 の認可（validBefore を含む）を結果に控えない",
    rule: "R1/R2 署名した以上、何に署名したかは receipt に残る",
    file: PAY,
    find: "      // 何に署名したか（validBefore を含む認可の全体）を控える。署名そのものは控えない。\n      facts.authorization = { ...authorization };",
    replace: "      // 何に署名したか（validBefore を含む認可の全体）を控える。署名そのものは控えない。\n      /* MUTANT: authorization not kept */",
  },
  {
    id: "M50",
    what: "vet402 の API 用のヘッダ（User-Agent・Authorization）を売り手への 402 の取得にも付ける",
    rule: "U5 売り手への要求は 0.7.0 の形のまま（名乗らない・鍵を渡さない）",
    file: PAY,
    find: "      ...(sellerRequestInit(sellerRequest) as RequestInit),\n      redirect: \"error\",\n      signal: AbortSignal.timeout(SELLER_READ_TIMEOUT_MS),\n    });",
    replace:
      "      ...(sellerRequestInit(sellerRequest) as RequestInit),\n      redirect: \"error\",\n      signal: AbortSignal.timeout(SELLER_READ_TIMEOUT_MS),\n      headers,\n    }); /* MUTANT */",
  },
  {
    id: "M51",
    what: "verified_terms の照合を ALLOW のときだけに戻す（WARN 免除で額超過を通す）",
    rule: "N7 verified_terms は免除の有無に関わらず照合",
    file: TERMS,
    find: "  if (hasKey && vtRaw !== null && vtRaw !== undefined && isPlainObject(vtRaw)) {",
    replace:
      "  if (/* MUTANT */ decision.recommendation === \"ALLOW\" && hasKey && vtRaw !== null && vtRaw !== undefined && isPlainObject(vtRaw)) {",
  },
  {
    id: "M52",
    what: "verified_terms が null のとき facts.payees を照合しない",
    rule: "whitehat S7/S9 payees 照合",
    file: TERMS,
    find: "  const payeeErr = payeesCheck();\n  if (payeeErr) return payeeErr;\n  return [\"price_unverified\"];",
    replace: "  /* MUTANT */ return [\"price_unverified\"];",
  },
  {
    id: "M53",
    what: "別レールの verified を payee_unverified ではなく payee_mismatch にする",
    rule: "adversary T3 payee_unverified_on_rail",
    file: TERMS,
    find: '      if (!inFacts) return ["payee_unverified_on_rail"];',
    replace: '      if (!inFacts) return /* MUTANT */ ["payee_mismatch"];',
  },
  {
    id: "M54",
    what: "decimals 不明でも raw 単位で額を比べる",
    rule: "whitehat S10 price_unverified",
    file: TERMS,
    find: '    const decimalsKnown = vtDecimals === null || vtDecimals === USDC_DECIMALS;',
    replace: "    const decimalsKnown = /* MUTANT */ true;",
  },
  {
    id: "M55",
    what: "支払いつき再送に期限 signal を付けない",
    rule: "payaudit-3 validBefore 期限",
    file: X402,
    find: "  const deadline = args.sellerWaitOwnedByFetch === true ? null : headerDeadline(waitMs);",
    replace: "  const deadline = null as ReturnType<typeof headerDeadline> | null; /* MUTANT */",
  },
  {
    id: "M56",
    what: "sameRail でなくても price_above_declared だけ見る",
    rule: "price_unverified on cross-asset",
    file: TERMS,
    find: '    if (sameRail) {\n      // Same chain and same asset: both amounts are in that asset\'s own unit. Stellar is the exception (see KNOWN_USDC_6).\n      if (accept.network.startsWith("stellar:")) return ["price_unverified"];\n      if (BigInt(accept.amount) > BigInt(amount)) return ["price_above_declared"];\n    } else {\n      return ["price_unverified"];\n    }',
    replace: '    if (sameRail) {\n      // Same chain and same asset: both amounts are in that asset\'s own unit. Stellar is the exception (see KNOWN_USDC_6).\n      if (accept.network.startsWith("stellar:")) return ["price_unverified"];\n      if (BigInt(accept.amount) > BigInt(amount)) return ["price_above_declared"];\n    } else {\n      /* MUTANT */ if (BigInt(accept.amount) > BigInt(amount)) return ["price_above_declared"];\n    }',
  },
  {
    id: "M58",
    what: "別の網の USDC 同士でも額を比べず必ず止める（0.10.3 の止めすぎ）",
    rule: "proof-payaudit-1 cross-chain USDC",
    file: TERMS,
    find: "      if (!bothUsdc || amount === null || !isDecimalUnits(amount)) return [\"price_unverified\"];",
    replace: "      if (!bothUsdc || amount === null || !isDecimalUnits(amount) || accept.amount !== \"__never__\") return /* MUTANT */ [\"price_unverified\"];",
  },
  {
    id: "M59",
    what: "別の網の USDC 同士で、高い額を通す",
    rule: "proof-payaudit-1 price_above_declared",
    file: TERMS,
    find: "      if (BigInt(accept.amount) > BigInt(amount)) return [\"price_above_declared\"];\n      return null;\n    }",
    replace: "      /* MUTANT */ return null;\n    }",
  },
  {
    id: "M60",
    what: "signal を見ない fetch との競争を外す（期限で返らない）",
    rule: "proof-payaudit-5 raceAbort",
    file: X402,
    find: "  if (signal === undefined) return work;\n  if (signal.aborted) return Promise.reject(signal.reason);",
    replace: "  if (signal === undefined || signal.aborted === signal.aborted) return work; /* MUTANT */\n  if (signal.aborted) return Promise.reject(signal.reason);",
  },
  {
    id: "M57",
    what: "Solana の支払いつき再送に期限 signal を付けない",
    rule: "payaudit-3 blockhash の寿命",
    file: SVM,
    find: "  const deadline = headerDeadline(SVM_BLOCKHASH_LIFETIME_MS);\n",
    replace: "  const deadline = headerDeadline(2 ** 31 - 1); /* MUTANT: no deadline */\n",
  },
  // ---- 1つの頼みを2つの網で2回払わない（0.17.0・cross-network-guard / cross-network-open-door / base-parity）----
  {
    id: "M61",
    what: "profileFor が celo を通す",
    rule: "G0 戸",
    file: CHAIN,
    find: "if (network === \"base\" || network === \"base-sepolia\") return CHAIN_PROFILES[network];",
    replace: "if (network === \"base\" || network === \"base-sepolia\" || network === \"celo\") return CHAIN_PROFILES[network]; /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M62",
    what: "pay の入口で網を確かめない",
    rule: "G0 戸",
    file: PAY_FN,
    find: "  const profile = profileFor(network);",
    replace: "  const profile: ChainProfile = network === \"base-sepolia\" ? profileFor(network) : profileFor(\"base\"); /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M63",
    what: "Celo を試験用の網と数える",
    rule: "G3 上限",
    file: CHAIN,
    find: "    attest: false,\n    testnet: false,",
    replace: "    attest: false,\n    testnet: true as boolean as false, /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M64",
    what: "上限の合算を attest で決める",
    rule: "G3 上限",
    file: SPEND,
    find: "return !profile.testnet;",
    replace: "return /* MUTANT */ profile.attest;",
    tests: TWO_CHAINS,
  },
  {
    id: "M65",
    what: "行の testnet を attest で決める",
    rule: "G3 上限",
    file: SPEND,
    find: "return profile.testnet;",
    replace: "return /* MUTANT */ !profile.attest;",
    tests: TWO_CHAINS,
  },
  {
    id: "M66",
    what: "用件の鍵の末尾を変える",
    rule: "G2 用件の鍵",
    file: JOB,
    find: "GET\\nbase`;",
    replace: "GET\\ncelo`; /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M67",
    what: "別網の鍵を作らない",
    rule: "G1 別網の鍵",
    file: GUARD,
    find: "  const others = Object.values(CHAIN_PROFILES).filter((p) => !p.testnet && p.network !== input.network);",
    replace: "  const others = Object.values(CHAIN_PROFILES).filter((p) => p.chainId === 0 + Number(/* MUTANT */ \"1\"));",
    tests: TWO_CHAINS,
  },
  {
    id: "M68",
    what: "別網の鍵に試験用の網を入れる",
    rule: "G1 別網の鍵",
    file: GUARD,
    find: "(p) => !p.testnet && p.network !== input.network",
    replace: "(p) => /* MUTANT */ p.network !== input.network",
    tests: TWO_CHAINS,
  },
  {
    id: "M69",
    what: "試験用の網と Solana にも別網の鍵を作る",
    rule: "G1 別網の鍵",
    file: GUARD,
    find: "  if (!input.payer.startsWith(\"0x\") || profileForCaip2(input.network)?.testnet !== false) return [];",
    replace: "  /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M70",
    what: "台帳の行に別網の鍵を入れない",
    rule: "G1 台帳",
    file: PAY,
    find: "...crossChain.siblings.map((s) => s.ledgerKey)])]",
    replace: ".../* MUTANT */ crossChain.siblings.slice(9).map((s) => s.ledgerKey)])]",
    tests: TWO_CHAINS,
  },
  {
    id: "M71",
    what: "自分の網の鍵だけを読む",
    rule: "G1 控え・メモリ",
    file: GUARD,
    find: "const keys = new Set([ctx.key, ...(ctx.crossChain?.siblings ?? []).map((s) => s.key)]);",
    replace: "const keys = new Set([ctx.key /* MUTANT */]);",
    tests: TWO_CHAINS,
  },
  {
    id: "M72",
    what: "メモリの番を自分の網の鍵だけで取る",
    rule: "G1 メモリ",
    file: GUARD,
    find: "  for (const key of keys) live.set(key, row);",
    replace: "  for (const key of keys.slice(0, 1)) live.set(key, row); /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M73",
    what: "終わった支払いを1つの鍵からしか外さない",
    rule: "G1 メモリ",
    file: GUARD,
    find: "  for (const [key, kept] of live) if (kept === row) live.delete(key);",
    replace: "  for (const [key, kept] of live) if (kept === row) { live.delete(key); return; /* MUTANT */ }",
    tests: TWO_CHAINS,
  },
  {
    id: "M74",
    what: "開始より後の配達の印を見ない",
    rule: "G1 印と開始時刻",
    file: GUARD,
    find: "if (at >= cross.startedAtMs && at <= Date.now())",
    replace: "if (/* MUTANT */ at < 0 && at <= Date.now())",
    tests: TWO_CHAINS,
  },
  {
    id: "M75",
    what: "前からある印でも止める",
    rule: "G1 買い直し",
    file: GUARD,
    find: "if (at >= cross.startedAtMs && at <= Date.now())",
    replace: "if (/* MUTANT */ at > 0 && at <= Date.now())",
    tests: TWO_CHAINS,
  },
  {
    id: "M76",
    what: "先の時刻の印でも止める",
    rule: "G1 買い直し",
    file: GUARD,
    find: "if (at >= cross.startedAtMs && at <= Date.now())",
    replace: "if (at >= cross.startedAtMs /* MUTANT */)",
    tests: TWO_CHAINS,
  },
  {
    id: "M77",
    what: "読めない印を無かった事にする",
    rule: "G1 印",
    file: GUARD,
    find: "  if (cross.unreadable) return",
    replace: "  if (/* MUTANT */ cross.unreadable && cross.marks.size > 99) return",
    tests: TWO_CHAINS,
  },
  {
    id: "M78",
    what: "記録を呼び出しの網で読む",
    rule: "G4 記録の網",
    file: GUARD,
    find: "  return { profile, rpcUrl: otherRpcUrl(profile.name, ctx.rpcUrl, ctx.rpcUrls) };",
    replace: "  return { profile: ctx.profile, rpcUrl: ctx.rpcUrl }; /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M79",
    what: "別網の記録を呼び出しの RPC で読む",
    rule: "G4 記録の網",
    file: GUARD,
    find: "  return rpcUrl === null ? null : callRpcUrl(name, undefined, rpcUrls);",
    replace: "  return rpcUrl === null ? null : callRpcUrl(name, /* MUTANT */ rpcUrl, rpcUrls);",
    tests: TWO_CHAINS,
  },
  {
    id: "M80",
    what: "rpcUrl: null でも別網を読む",
    rule: "G4 記録の網",
    file: GUARD,
    find: "  return rpcUrl === null ? null : callRpcUrl(name, undefined, rpcUrls);",
    replace: "  return callRpcUrl(name, undefined, rpcUrls); /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M81",
    what: "台帳の行を呼び出しの RPC で読む",
    rule: "G4 記録の網",
    file: GUARD,
    find: "    return { profile: rowProfile, rpcUrl: otherRpcUrl(rowProfile.name, ctx.rpcUrl, ctx.rpcUrls) };",
    replace: "    return { profile: rowProfile, rpcUrl: ctx.rpcUrl }; /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M82",
    what: "findEarlierPayment が1つの RPC を全部の網に使う",
    rule: "G4 網ごとの RPC",
    file: GUARD,
    find: "(profile.name === (query.network ?? \"base\") ? callRpcUrl : otherRpcUrl)",
    replace: "(/* MUTANT */ profile.name.length > 0 ? callRpcUrl : otherRpcUrl)",
    tests: TWO_CHAINS,
  },
  {
    id: "M83",
    what: "rpcUrls の値を確かめない",
    rule: "G4 網ごとの RPC",
    file: GUARD,
    find: "!Object.hasOwn(CHAIN_PROFILES, name) || typeof value !== \"string\"",
    replace: "/* MUTANT */ typeof value !== \"string\"",
    tests: TWO_CHAINS,
  },
  {
    id: "M84",
    what: "期限切れの前に網の番号を比べない",
    rule: "G4 RPC の網",
    file: JOURNAL,
    find: "    if (isMainnetBesidesBase(profile) && hexToNumber(",
    replace: "    if (/* MUTANT */ profile.testnet && hexToNumber(",
    tests: TWO_CHAINS,
  },
  {
    id: "M85",
    what: "Base の記録でも網の番号を読む",
    rule: "Base を変えない",
    file: JOURNAL,
    find: "    if (isMainnetBesidesBase(profile) && hexToNumber(",
    replace: "    if (/* MUTANT */ !profile.testnet && hexToNumber(",
    tests: TWO_CHAINS,
  },
  {
    id: "M86",
    what: "署名の前に別網の記録を読み直さない",
    rule: "G1 控えの順番",
    file: GUARD,
    find: "known)) throw new EarlierPaymentRefusal(isJournalRecord(stored) ? stored : null);\n    }",
    replace: "known) && /* MUTANT */ stored === 0) throw new EarlierPaymentRefusal(isJournalRecord(stored) ? stored : null);\n    }",
    tests: TWO_CHAINS,
  },
  {
    id: "M87",
    what: "署名の前に印を読み直さない",
    rule: "G1 控えの順番",
    file: GUARD,
    find: "      if (mark !== null && mark.nonce !== first?.nonce && !ctx.allowRepeatPayment)",
    replace: "      if (/* MUTANT */ mark === undefined && mark !== null)",
    tests: TWO_CHAINS,
  },
  {
    id: "M88",
    what: "前からある印でも署名の前に止まる",
    rule: "G1 買い直し",
    file: GUARD,
    find: "      if (mark !== null && mark.nonce !== first?.nonce && !ctx.allowRepeatPayment)",
    replace: "      if (/* MUTANT */ first !== undefined && mark !== null && !ctx.allowRepeatPayment)",
    tests: TWO_CHAINS,
  },
  {
    id: "M89",
    what: "Base の鍵へ写さない",
    rule: "G1 写し",
    file: GUARD,
    find: "      if (!besidesBase || shared === null || row.record === null) return;",
    replace: "      if (/* MUTANT */ besidesBase || shared === null || row.record === null) return;",
    tests: TWO_CHAINS,
  },
  {
    id: "M90",
    what: "署名の後の写しを呼ばない",
    rule: "G1 写し",
    file: PAY,
    find: "      await claim.signedEvm();",
    replace: "      /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M91",
    what: "onSigned を待たずに送る",
    rule: "G1 写し",
    file: X402,
    find: "  await args.onSigned?.({ nonce",
    replace: "  void /* MUTANT */ args.onSigned?.({ nonce",
    tests: TWO_CHAINS,
  },
  {
    id: "M92",
    what: "人の写しも消す",
    rule: "G1 写し",
    file: GUARD,
    find: "if (isJournalRecord(stored) && stored.nonce === row.record?.nonce) await shared!.put",
    replace: "if (/* MUTANT */ isJournalRecord(stored)) await shared!.put",
    tests: TWO_CHAINS,
  },
  {
    id: "M93",
    what: "写しを消さない",
    rule: "G1 写し",
    file: GUARD,
    find: "        await removeCopies();",
    replace: "        /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M94",
    what: "印を書かない",
    rule: "G1 印",
    file: GUARD,
    find: "    if (shared === null || row.record === null || (!besidesBase && hadLedgerRow && once === null)) return true;",
    replace: "    if (shared === null || row.record === null || /* MUTANT */ hadLedgerRow || !hadLedgerRow) return true;",
    tests: TWO_CHAINS,
  },
  {
    id: "M95",
    what: "条件つき書き込みの無い控えにも、台帳に行のある Base の印を書く",
    rule: "Base を変えない",
    file: GUARD,
    find: "(!besidesBase && hadLedgerRow && once === null)) return true;",
    replace: "/* MUTANT */ false) return true;",
    tests: TWO_CHAINS,
  },
  {
    id: "M96",
    what: "印を書けなくても控えを消す",
    rule: "G1 印",
    file: GUARD,
    find: "      return true;\n    } catch {\n      return false;\n    }",
    replace: "      return true;\n    } catch {\n      return /* MUTANT */ true;\n    }",
    tests: TWO_CHAINS,
  },
  {
    id: "M97",
    what: "Celo の release を台帳から先に戻す",
    rule: "G1 控えの順番",
    file: GUARD,
    find: "        await restoreRecord();\n        await finishLedgerRow(ctx, row, \"released\");\n      } finally",
    replace: "        /* MUTANT */ await finishLedgerRow(ctx, row, \"released\");\n        await restoreRecord();\n      } finally",
    tests: TWO_CHAINS,
  },
  {
    id: "M98",
    what: "名前つきで人の記録を上書きして戻す",
    rule: "G1 名前つき",
    file: GUARD,
    find: "!namedKeyIsMine(await ctx.journal.get(ctx.key), row.record, ctx.profile)) return;",
    replace: "/* MUTANT */ false) return;",
    tests: TWO_CHAINS,
  },
  {
    id: "M99",
    what: "名前つきの読み直しを常に通す",
    rule: "G1 名前つき",
    file: GUARD,
    find: "  if (isJournalRecord(stored) && stored.nonce === record.nonce) return true;",
    replace: "  if (/* MUTANT */ record.nonce !== \"\") return true;",
    tests: TWO_CHAINS,
  },
  {
    id: "M100",
    what: "名前つきの読み直しが自分の記録で止まる",
    rule: "G1 名前つき",
    file: GUARD,
    find: "  if (isJournalRecord(stored) && stored.nonce === record.nonce) return true;",
    replace: "  if (/* MUTANT */ record.nonce === \"\") return true;",
    tests: TWO_CHAINS,
  },
  {
    id: "M101",
    what: "名前つきで書く直前に別網の未決を見ない",
    rule: "G1 名前つき",
    file: GUARD,
    find: "  if (speaksFor(stored, allowRepeatPayment, known)) throw new EarlierPaymentRefusal(stored);",
    replace: "  if (/* MUTANT */ stored.nonce === \"\" && speaksFor(stored, allowRepeatPayment, known)) throw new EarlierPaymentRefusal(stored);",
    tests: TWO_CHAINS,
  },
  {
    id: "M102",
    what: "名前つきの safePay が書いた後に読み直さない",
    rule: "G1 名前つき",
    file: SAFE,
    find: "if (!namedKeyIsMine(kept, record, profile)) throw",
    replace: "if (/* MUTANT */ record === null) throw",
    tests: TWO_CHAINS,
  },
  {
    id: "M103",
    what: "名前つきの記録を呼び出しの網で読む",
    rule: "G4 記録の網",
    file: SAFE,
    find: "railOf({ profile, rpcUrl, rpcUrls: options.rpcUrls }, previousPayment.network)",
    replace: "railOf({ profile, rpcUrl, rpcUrls: options.rpcUrls }, /* MUTANT */ profile.network)",
    tests: TWO_CHAINS,
  },
  {
    id: "M104",
    what: "別の店へ払う時に元の要求の別網の鍵を渡さない",
    rule: "G1 別の店",
    file: SAFE,
    find: "      rpcUrl,\n      ...handDown(crossChain),\n",
    replace: "      rpcUrl, /* MUTANT */\n",
    tests: TWO_CHAINS,
  },
  {
    id: "M105",
    what: "Celo で控えと台帳を求めない",
    rule: "G7 記録の置き場",
    file: GUARD,
    find: "      if (besidesBase) await assertRecordsKept(ctx);",
    replace: "      /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M106",
    what: "開始の記録が無くても進む",
    rule: "G7 記録の置き場",
    file: GUARD,
    find: " || ctx.ledgerFacts.callStart === undefined) {",
    replace: " /* MUTANT */) {",
    tests: TWO_CHAINS,
  },
  {
    id: "M107",
    what: "別網の鍵を調べていなくても進む",
    rule: "G7 記録の置き場",
    file: GUARD,
    find: "  if (cross === undefined || cross.siblings.length === 0) throw",
    replace: "  if (cross === undefined) return; /* MUTANT */\n  if (cross.siblings.length === 99) throw",
    tests: TWO_CHAINS,
  },
  {
    id: "M108",
    what: "ディスクに残るかを確かめない",
    rule: "G7 記録の置き場",
    file: GUARD,
    find: "  if ((await cross.keptIn?.durable?.()) !== true) {",
    replace: "  if (/* MUTANT */ (await cross?.keptIn?.durable?.()) === false && ctx.key === \"\") {",
    tests: TWO_CHAINS,
  },
  {
    id: "M109",
    what: "Celo で台帳の故障を見逃す",
    rule: "G7 記録の置き場",
    file: GUARD,
    find: "if (!isMainnetBesidesBase(ctx.profile) && !ledgerInfraBlocksSigning",
    replace: "if (/* MUTANT */ !ledgerInfraBlocksSigning",
    tests: TWO_CHAINS,
  },
  {
    id: "M110",
    what: "Base も台帳の故障で止める",
    rule: "Base を変えない",
    file: GUARD,
    find: "if (!isMainnetBesidesBase(ctx.profile) && !ledgerInfraBlocksSigning",
    replace: "if (/* MUTANT */ isMainnetBesidesBase(ctx.profile) && !ledgerInfraBlocksSigning",
    tests: TWO_CHAINS,
  },
  {
    id: "M111",
    what: "ブロックの間隔を2秒と決める",
    rule: "G5 取引を探す幅",
    file: GUARD,
    find: "ageSec / profile.blockSeconds",
    replace: "ageSec / /* MUTANT */ 2",
    tests: TWO_CHAINS,
  },
  {
    id: "M112",
    what: "遡る上限を 9000 と決める",
    rule: "G5 取引を探す幅",
    file: GUARD,
    find: "const cap = BigInt(profile.logBlocks);",
    replace: "const cap = BigInt(/* MUTANT */ 9_000);",
    tests: [...TWO_CHAINS, "test/chain-profile-block-time.test.mjs"],
  },
  {
    id: "M162",
    what: "1回の getLogs の幅を 9000 に広げる",
    rule: "G5 取引を探す幅",
    file: GUARD,
    find: "const PUBLIC_LOG_SPAN = 2_000n;",
    replace: "const PUBLIC_LOG_SPAN = /* MUTANT */ 9_000n;",
    tests: [...TWO_CHAINS, "test/chain-profile-block-time.test.mjs"],
  },
  {
    id: "M113",
    what: "前の支払いの RPC の表を渡さない",
    rule: "G6 前の支払い",
    file: FIND_BUY,
    find: "rpcUrl: options.rpcUrl, rpcUrls: options.rpcUrls, fetch: options.fetch",
    replace: "rpcUrl: options.rpcUrl, /* MUTANT */ fetch: options.fetch",
    tests: TWO_CHAINS,
  },
  {
    id: "M114",
    what: "前の支払いの網を Base と言う",
    rule: "G6 前の支払い",
    file: FIND_BUY,
    find: "profileForCaip2(row.network) ?? BASE_PROFILE",
    replace: "/* MUTANT */ profileForCaip2(\"\") ?? BASE_PROFILE",
    tests: TWO_CHAINS,
  },
  {
    id: "M115",
    what: "印を支払いの一覧に混ぜる（メモリ）",
    rule: "印は支払いでない",
    file: JOURNAL,
    find: ".filter(([key]) => !key.startsWith(DELIVERED_KEY_PREFIX))",
    replace: "/* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M116",
    what: "印を支払いの一覧に混ぜる（ファイル）",
    rule: "印は支払いでない",
    file: FILE_JOURNAL,
    find: "key.startsWith(DELIVERED_KEY_PREFIX) ? \"done-\" : \"\"",
    replace: "/* MUTANT */ \"\"",
    tests: TWO_CHAINS,
  },
  {
    id: "M117",
    what: "止めた支払いの記録を返さない",
    rule: "G1 前の支払いの表示",
    file: PAY,
    find: "refusal instanceof EarlierPaymentRefusal ? refusal.record\n",
    replace: "/* MUTANT */ refusal === undefined ? null\n",
    tests: TWO_CHAINS,
  },
  {
    id: "M118",
    what: "名前つきの safePay が書く前に別網の未決を見ない",
    rule: "G1 名前つき",
    file: SAFE,
    find: "                if (crossed) {\n",
    replace: "                if (/* MUTANT */ crossed && network === \"base-sepolia\") {\n",
    tests: TWO_CHAINS,
  },
  {
    id: "M119",
    what: "名前つきの safePay が人の記録を上書きして戻す",
    rule: "G1 名前つき",
    file: SAFE,
    find: "if (!crossed || namedKeyIsMine(await journal.get(idempotencyKey), record, profile)) await journal.put",
    replace: "/* MUTANT */ await journal.put",
    tests: TWO_CHAINS,
  },
  {
    id: "M120",
    what: "同時に来た2つを同期で確かめない",
    rule: "G1 メモリ",
    file: GUARD,
    find: "  if (keys.some((key) => live.has(key))) return claimPayment(ctx);",
    replace: "  /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M121",
    what: "読めない形の記録を無かった事にする",
    rule: "G1 控えの順番",
    file: GUARD,
    find: "  if (!isJournalRecord(stored)) return true;",
    replace: "  if (!isJournalRecord(stored)) return /* MUTANT */ false;",
    tests: TWO_CHAINS,
  },
  {
    id: "M122",
    what: "印より先に台帳の行を閉じる",
    rule: "G1 印",
    file: GUARD,
    find: "      const marked = await markDelivered(txHash);",
    replace: "      if (besidesBase) await closeRow(); /* MUTANT */\n      const marked = await markDelivered(txHash);",
    tests: TWO_CHAINS,
  },
  {
    id: "M123",
    what: "別の URL へ払った要求を忘れる",
    rule: "G1 別の店",
    file: GUARD,
    find: "  if (alias === undefined || live.has(own)) return own;",
    replace: "  if (/* MUTANT */ alias === undefined || own !== \"\") return own;",
    tests: TWO_CHAINS,
  },
  {
    id: "M124",
    what: "別の網で払った記録の上書きを、書けない控えと同じに扱う",
    rule: "G1 名前つき",
    file: GUARD,
    find: "          if (err instanceof EarlierPaymentRefusal) throw err;\n          if (row",
    replace: "          /* MUTANT */ if (row",
    tests: TWO_CHAINS,
  },
  {
    id: "M125",
    what: "控えのファイルが、残る物だと言わない",
    rule: "G7 記録の置き場",
    file: FILE_JOURNAL,
    find: "    durable: () => true,",
    replace: "    durable: () => /* MUTANT */ false,",
    tests: TWO_CHAINS,
  },
  {
    id: "M126",
    what: "壊れた印を期限の後も残す",
    rule: "G1 印",
    file: FILE_JOURNAL,
    find: " || key.startsWith(DELIVERED_KEY_PREFIX);",
    replace: " /* MUTANT */;",
    tests: TWO_CHAINS,
  },
  {
    id: "M127",
    what: "早く止まる時に別網の支払いを見ない",
    rule: "G1 前の支払いの表示",
    file: PAY_FN,
    find: "      crossChain: await crossChainOf(request, { journal, startedAtMs, also: crossChain }),",
    replace: "      /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M128",
    what: "早く止まる時に別網の支払いを見ない（payOrRefuse）",
    rule: "G1 前の支払いの表示",
    file: PAY,
    find: "      crossChain: await crossChainOf(request, { journal: kept.journal, startedAtMs, also: facts.crossChain }),",
    replace: "      /* MUTANT */",
    tests: TWO_CHAINS,
  },
  {
    id: "M129",
    what: "売り手へ行く前に印を読まない",
    rule: "G1 印と開始時刻",
    file: PAY,
    find: "  if (journal !== null) {\n    facts.crossChain",
    replace: "  if (/* MUTANT */ journal !== null && startedAtMs < 0) {\n    facts.crossChain",
    tests: TWO_CHAINS,
  },
  {
    id: "M130",
    what: "売り手へ行く前に印を読まない（pay）",
    rule: "G1 印と開始時刻",
    file: PAY_FN,
    find: "  const crossChain = journal === null ? outer :",
    replace: "  const crossChain = /* MUTANT */ startedAtMs > 0 ? outer :",
    tests: TWO_CHAINS,
  },
  {
    id: "M131",
    what: "古い印を片付けない",
    rule: "印は1日で消える",
    file: FILE_JOURNAL,
    find: "      await dropOldMarks(dir);",
    replace: "      if (/* MUTANT */ dir === \"\") await dropOldMarks(dir);",
    tests: TWO_CHAINS,
  },
  {
    id: "M132",
    what: "片付けで未決の記録も消す",
    rule: "印は1日で消える",
    file: FILE_JOURNAL,
    find: "if (!mark && !MARK_LEFTOVER_RE.test(name)) continue;",
    replace: "if (/* MUTANT */ name === \"\") continue;",
    tests: TWO_CHAINS,
  },
  {
    id: "M133",
    what: "別名へ移した後に日時を見直さない",
    rule: "印は1日で消える",
    file: FILE_JOURNAL,
    find: "if (!(await isOld(aside))) {",
    replace: "if (/* MUTANT */ aside === \"\") {",
    tests: TWO_CHAINS,
  },
  {
    id: "M134",
    what: "印に URL を残す",
    rule: "印は支払いでない",
    file: GUARD,
    find: "...paid, resource: \"about:blank\", idempotencyKey",
    replace: "...paid, /* MUTANT */ idempotencyKey",
    tests: TWO_CHAINS,
  },
  {
    id: "M135",
    what: "控えを無い時だけ作らない",
    rule: "無い時だけ作る",
    file: "src/payment-guard.ts",
    find: "if (once === null) await ctx.journal.put(ctx.key, record);",
    replace: "if (once === null || ctx.key !== /* MUTANT */ \"\") await ctx.journal.put(ctx.key, record);",
    tests: ONE_WRITER,
  },
  {
    id: "M136",
    what: "今ある控えが何かを見ずに置き換える",
    rule: "無い時だけ作る",
    file: "src/payment-guard.ts",
    find: "if (speaksFor(stored, ctx.allowRepeatPayment, known)) throw new EarlierPaymentRefusal(replaced);",
    replace: "if (/* MUTANT */ false && speaksFor(stored, ctx.allowRepeatPayment, known)) throw new EarlierPaymentRefusal(replaced);",
    tests: ONE_WRITER,
  },
  {
    id: "M137",
    what: "作れなくても財布に頼む",
    rule: "無い時だけ作る",
    file: "src/payment-guard.ts",
    find: "if ((await once.create(ctx.key, record, replaced?.nonce ?? null)) !== true) {",
    replace: "if ((await once.create(ctx.key, record, replaced?.nonce ?? null)) !== true && ctx.key === /* MUTANT */ \"\") {",
    tests: ONE_WRITER,
  },
  {
    id: "M138",
    what: "控えを誰の物でも書き換える",
    rule: "自分の物だけ戻す・消す",
    file: "src/payment-guard.ts",
    find: "if (once === null) await journal.put(ctx.key, record);",
    replace: "if (once === null || ctx.key !== /* MUTANT */ \"\") await journal.put(ctx.key, record);",
    tests: ONE_WRITER,
  },
  {
    id: "M139",
    what: "財布の前に自分の網の印を読まない",
    rule: "自分の網の印も読む",
    file: "src/payment-guard.ts",
    find: "if (once !== null) marks.push(...(ctx.crossChain?.ownMarks ?? []));",
    replace: "if (/* MUTANT */ false) marks.push(...(ctx.crossChain?.ownMarks ?? []));",
    tests: ONE_WRITER,
  },
  {
    id: "M140",
    what: "始めに自分の網の印を読まない",
    rule: "自分の網の印も読む",
    file: "src/payment-guard.ts",
    find: "if (siblings.length > 0 && conditionalWrites(args.journal) !== null) read.push(ownMark);",
    replace: "if (/* MUTANT */ false) read.push(ownMark);",
    tests: ONE_WRITER,
  },
  {
    id: "M141",
    what: "台帳の行があると印を書かない",
    rule: "台帳の行があっても印を書く",
    file: "src/payment-guard.ts",
    find: "(!besidesBase && hadLedgerRow && once === null)",
    replace: "(!besidesBase && hadLedgerRow /* MUTANT */)",
    tests: ONE_WRITER,
  },
  {
    id: "M142",
    what: "同じミリ秒の次の購入を止める",
    rule: "次の購入は通る",
    file: "src/payment-guard.ts",
    find: "if (at === cross.startedAtMs && lastDelivered.nonces.has(mark!.nonce)) continue;",
    replace: "if (/* MUTANT */ false) continue;",
    tests: ONE_WRITER,
  },
  {
    id: "M143",
    what: "ファイルの控えを上書きで作る",
    rule: "無い時だけ作る",
    file: "src/file-payment-journal.ts",
    find: "if (stored !== null && stored.nonce !== after) return false;",
    replace: "if (/* MUTANT */ stored === undefined) return false;",
    tests: ONE_WRITER,
  },
  {
    id: "M144",
    what: "ファイルの控えを誰の物でも書き換える",
    rule: "自分の物だけ戻す・消す",
    file: "src/file-payment-journal.ts",
    find: "if ((await get(key))?.nonce !== nonce) return false;",
    replace: "if (/* MUTANT */ nonce === \"\") return false;",
    tests: ONE_WRITER,
  },
  {
    id: "M145",
    what: "ファイルの控えに錠を使わない",
    rule: "読む・比べる・書くを1人ずつ",
    file: "src/file-payment-journal.ts",
    find: "return withFileLock(dir, lock, task, waitMs);",
    replace: "return dir === /* MUTANT */ \"\" ? withFileLock(dir, lock, task, waitMs) : task();",
    tests: ONE_WRITER,
  },
  {
    id: "M146",
    what: "1日前の錠を残す",
    rule: "古い錠は消える",
    file: "src/file-payment-journal.ts",
    find: "await dropIfOldRecordLock(file).catch(() => undefined);",
    replace: "await /* MUTANT */ dropIfOld(file).catch(() => undefined);",
    tests: ONE_WRITER,
  },
  {
    id: "M147",
    what: "メモリの控えを上書きで作る",
    rule: "無い時だけ作る",
    file: "src/safe-pay-journal.ts",
    find: "if (r !== undefined && r.nonce !== after) return false;",
    replace: "if (/* MUTANT */ false) return false;",
    tests: ONE_WRITER,
  },
  {
    id: "M148",
    what: "メモリの控えを誰の物でも書き換える",
    rule: "自分の物だけ戻す・消す",
    file: "src/safe-pay-journal.ts",
    find: "if (rows.get(key)?.nonce !== nonce) return false;",
    replace: "if (/* MUTANT */ false) return false;",
    tests: ONE_WRITER,
  },
  {
    id: "M149",
    what: "受け取りの知らせが新しい控えを消す",
    rule: "自分の物だけ戻す・消す",
    file: "src/safe-pay-journal.ts",
    find: "if (once !== null) return (await once.swap(key, record, record.nonce)) === true;",
    replace: "if (/* MUTANT */ false) return true;",
    tests: ONE_WRITER,
  },
  {
    id: "M150",
    what: "代わりの売り手の時に条件つき書き込みを隠す",
    rule: "2つの鍵を両方か無しで",
    file: "src/safe-pay.ts",
    find: "const conditional: Partial<SafePayJournal> = once === null ? {} : {",
    replace: "const conditional: Partial<SafePayJournal> = once === null || /* MUTANT */ Date.now() > 0 ? {} : {",
    tests: ONE_WRITER,
  },
  {
    id: "M151",
    what: "2つ目が取れなくても1つ目を残す",
    rule: "2つの鍵を両方か無しで",
    file: "src/safe-pay.ts",
    find: "await takeBack(keyA, before ?? unsigned, record.nonce);",
    replace: "/* MUTANT */",
    tests: ONE_WRITER,
  },
  {
    id: "M152",
    what: "印を錠なしで書く",
    rule: "新しい印はいつも見える",
    file: "src/file-payment-journal.ts",
    find: "await withRecordLock(dir, path, async (token) => {\n        if (!(await writeRecordIfLockHeld(path, record, lock, token, false))) throw new Error(\"payment_journal_lock_lost\");\n      });",
    replace: "await /* MUTANT */ writeRecord(path, record);",
    tests: ONE_WRITER,
  },
  {
    id: "M153",
    what: "リンクの使えない所で新しい印を戻さない",
    rule: "新しい印はいつも見える",
    file: "src/file-payment-journal.ts",
    find: "!== \"EEXIST\") await rename(aside, path);",
    replace: "=== /* MUTANT */ \"\") await rename(aside, path);",
    tests: ONE_WRITER,
  },
  {
    id: "M154",
    what: "生きている同じPCの錠をmtimeだけで外す",
    rule: "錠は生きたPIDを残す",
    file: "src/file-payment-journal.ts",
    find: "if (!recordLockAgeDropAllowed(fs, lockPath)) return;",
    replace: "if (/* MUTANT */ false && !recordLockAgeDropAllowed(fs, lockPath)) return;",
    tests: ["test/journal-once.test.mjs"],
  },
  {
    id: "M156",
    what: "無い所へのcreateをlinkではなく上書きで作る",
    rule: "createはlinkでEEXISTなら失敗",
    file: "src/file-payment-journal.ts",
    find: "return writeRecordIfLockHeld(path, record, lock, token, stored === null);",
    replace: "return writeRecordIfLockHeld(path, record, lock, token, /* MUTANT */ false);",
    tests: ["test/journal-once.test.mjs"],
  },
  {
    id: "M157",
    what: "書いた後に錠のtokenを見ない",
    rule: "書く前後でtokenを確かめる",
    file: "src/file-payment-journal.ts",
    find: "  if (recordLockPauseAfterPublish) await recordLockPauseAfterPublish(path);\n  return lockTokenMatches(fs, lock, token);\n}",
    replace: "  if (recordLockPauseAfterPublish) await recordLockPauseAfterPublish(path);\n  return /* MUTANT */ true;\n}",
    tests: ["test/journal-once.test.mjs"],
  },
  {
    id: "M158",
    what: "代わりの売り手の戻しを1回しか試さない",
    rule: "戻しのswapは最大3回",
    file: "src/safe-pay.ts",
    find: "for (let i = 0; i < 3; i += 1) {",
    replace: "for (let i = 0; i < /* MUTANT */ 1; i += 1) {",
    tests: ["test/journal-once.test.mjs"],
  },
  {
    id: "M159",
    what: "壊れた古い控えをどかさずに作る",
    rule: "壊れた控えは1日で支払いを止めなくなる",
    file: "src/file-payment-journal.ts",
    find: "        if (stored === null) {\n",
    replace: "        if (/* MUTANT */ false) {\n",
    tests: ["test/journal-once.test.mjs"],
  },
  {
    id: "M160",
    what: "戻しのswapのfalseを成功と見る",
    rule: "2つの鍵を両方か無しで",
    file: "src/safe-pay.ts",
    find: "if ((await once!.swap(key, back, nonce)) === true) return;",
    replace: "await once!.swap(key, back, nonce); /* MUTANT */ return;",
    tests: ["test/journal-once.test.mjs"],
  },
  {
    id: "M161",
    what: "2つ目の鍵に残った自分の記録を戻さない",
    rule: "2つの鍵を両方か無しで",
    file: "src/safe-pay.ts",
    find: "await takeBack(keyB, unsigned, record.nonce);",
    replace: "/* MUTANT */",
    tests: ["test/journal-once.test.mjs"],
  },
  {
    id: "M163",
    what: "上限に数える支払いを予約せずに通す",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/before-payment.ts",
    find: "return settings.unbought(ctx.paymentRequired, ctx.selectedRequirements);",
    replace: "return /* MUTANT */ undefined;",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M164",
    what: "記録と合った支払いかを見ずに、全部を記録どおりとする",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/before-payment.ts",
    find: "confirmed: isObject(selected) ? termsMatched : rows.length > 0 && rows.every((row) => row.terms_match === true),",
    replace: "/* MUTANT */ confirmed: true,",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M165",
    what: "設定が無い時も未購入の店を通す",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/before-payment.ts",
    find: "const mayPass = settings.unbought !== null && decision",
    replace: "/* MUTANT */ const mayPass = decision",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M166",
    what: "ほかの理由が付いた WARN も未購入とみなす",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/unbought-sellers.ts",
    find: "    codes.every((c) => NEUTRAL.has(c) || NO_PURCHASE.has(c)) &&\n",
    replace: "      /* MUTANT */\n",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M167",
    what: "1回の上限を見ない",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/unbought-sellers.ts",
    find: "if (p.amount > maxPerPayment) return",
    replace: "/* MUTANT */ if (false) return",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M168",
    what: "合計の上限を見ない（メモリ）",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/unbought-sellers.ts",
    find: "      if (held + amount > maxTotal) return false;\n",
    replace: "      /* MUTANT */\n",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M169",
    what: "合計の上限を見ない（ファイル）",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/file-unbought-ledger.ts",
    find: "      if (held + amount > maxTotal) return false;\n",
    replace: "      /* MUTANT */\n",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M170",
    what: "網と資産を見ない",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/unbought-sellers.ts",
    find: "if (p.network !== network || !sameAsset(p.asset, asset)) return",
    replace: "/* MUTANT */ if (false) return",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M171",
    what: "exact でない支払いも通す",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/unbought-sellers.ts",
    find: "if (p.scheme !== \"exact\") return",
    replace: "/* MUTANT */ if (false) return",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M172",
    what: "読めない台帳を0と読む",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/file-unbought-ledger.ts",
    find: "if (error.code === \"ENOENT\" && !written) return null;",
    replace: "/* MUTANT */ return null;",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M173",
    what: "選ばれていない支払いを、先頭の選択肢とみなす",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/unbought-sellers.ts",
    find: "if (!selected && offers.length !== 1) return",
    replace: "/* MUTANT */ if (false) return",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M174",
    what: "402 が名指しした URL の記録と合う支払いまで数える",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/before-sign.ts",
    find: "confirmed ||= other.confirmed;",
    replace: "/* MUTANT */",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M175",
    what: "掲載も未掲載も名乗る答えを、未購入の店として通す",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/unbought-sellers.ts",
    find: "body.not_in_catalog !== true &&",
    replace: "/* MUTANT */",
    tests: ["test/unbought-sellers.test.mjs"],
  },
  {
    id: "M176",
    what: "読めない onAllowed を黙って通す",
    rule: "unboughtSellers: 記録の無い支払いは上限の中だけ",
    file: "src/unbought-sellers.ts",
    find: "if (onAllowed !== undefined && typeof onAllowed !== \"function\") throw",
    replace: "/* MUTANT */ if (false) throw",
    tests: ["test/unbought-sellers.test.mjs"],
  },
];

// ---------- 分けて回す（CI 用） ----------
// `--shard 1/3` は MUTATIONS を順に 1/3 ずつ配る。全部の shard を合わせると全件になる。指定が無ければ全件。
// 形の違う指定は、1 件も回さずに緑にしないため exit 2。
const cliArg = process.argv.slice(2);
let shard = { index: 1, count: 1 };
let onlyIds = null;
if (cliArg[0] === "--only") {
  onlyIds = new Set(cliArg.slice(1).filter((id) => /^M\d+$/.test(id)));
  if (onlyIds.size === 0) {
    console.error(`usage: node test-mutations.mjs --only M154 [M155 …]  (got: ${cliArg.join(" ")})`);
    process.exit(2);
  }
} else if (cliArg.length > 0) {
  const m = cliArg.length === 2 && cliArg[0] === "--shard" ? /^([1-9]\d?)\/([1-9]\d?)$/.exec(cliArg[1]) : null;
  shard = { index: Number(m?.[1]), count: Number(m?.[2]) };
  if (!m || shard.index > shard.count || shard.count > MUTATIONS.length) {
    console.error(`usage: node test-mutations.mjs [--shard <i>/<n>] | [--only M154 …]  (got: ${cliArg.join(" ")})`);
    process.exit(2);
  }
}
const SELECTED = onlyIds
  ? MUTATIONS.filter((m) => onlyIds.has(m.id))
  : MUTATIONS.filter((_, i) => i % shard.count === shard.index - 1);

// ---------- 実行器 ----------

const TEST_FILES = (await readdir(join(ROOT, "test")))
  .filter((f) => f.endsWith(".test.mjs"))
  .map((f) => `test/${f}`);
// Each mutation runs these groups in order and stops at the first red one. Together they are every test file, so a mutation
// survives only when all of them stay green. The order is only for time: a file that takes long goes later.
const files = (names) => names.map((f) => `test/${f}.test.mjs`);
const MID = files(["base-parity", "safe-pay-journal", "earlier-payment-matrix", "balance", "ledger-repeat", "wallet-status", "mppx", "vet402-fetch", "overlap", "cross-network-open-door"]);
const HEAVY = files(["earlier-payment-early-stop", "spend-ledger-pay", "find-and-buy", "cross-network-guard", "spend-ledger-file", "journal-once", "scored-buyer-run"]);
const LATER = new Set([...MID, ...HEAVY]);
const LIGHT = TEST_FILES.filter((f) => !LATER.has(f));
const GROUPS = [LIGHT, MID, HEAVY];
if (GROUPS.some((g) => g.length === 0) || [...GROUPS.flat()].sort().join() !== [...TEST_FILES].sort().join()) {
  throw new Error("MID and HEAVY have to name test files that are there, each one once, and leave some for LIGHT");
}
const TSC = join(ROOT, "node_modules", ".bin", "tsc");

/**
 * tsc → node --test。tsc が赤なら「build」で止まったことを区別して返す。
 * steps は順に回す試験の束。前の束が赤なら後の束は回さない（赤は 1 つで殺した事になる）。基準と復元の確かめは、全部を 1 度に回す。
 */
async function buildAndTest(steps = [TEST_FILES]) {
  const build = await run(TSC, [], { cwd: ROOT });
  if (build.code !== 0) return { code: build.code, fail: "build", failed: [], stage: "build" };
  let t;
  for (const tests of steps) {
    if (tests.length === 0) throw new Error("no test file to run");
    t = await run("node", ["--test", ...tests], { cwd: ROOT });
    if (t.code !== 0) break;
  }
  const fail = /^# fail (\d+)$/m.exec(t.out)?.[1] ?? /ℹ fail (\d+)/.exec(t.out)?.[1] ?? "?";
  const failed = [...t.out.matchAll(/^ {0,4}✖ (.+?) \(/gm)].map((m) => m[1]);
  return { code: t.code, fail, failed: [...new Set(failed)], stage: "test", report: t.timedOut
      ? `stopped after ${RUN_TIMEOUT_MS / 1000} seconds. Still running: ${t.unfinished.join(", ") || "unknown"}`
      : t.out.slice(t.out.lastIndexOf("✖ failing tests:")) };
}

async function countMutantMarkers() {
  let n = 0;
  for (const f of [PAY, SUB, X402, SVM, SHAPES, GUARD, CHAIN, JOURNAL, FILE_JOURNAL, SPEND, JOB, PAY_FN, SAFE, FIND_BUY]) n += (await readFile(join(ROOT, f), "utf8")).split("MUTANT").length - 1;
  return n;
}

function pad(s, w) {
  // 全角は2幅として揃える（表を等幅で読めるように）。
  const width = [...String(s)].reduce((a, c) => a + (/[^\x00-\x7f]/.test(c) ? 2 : 1), 0);
  return String(s) + " ".repeat(Math.max(0, w - width));
}

const t0 = Date.now();

if ((await countMutantMarkers()) !== 0) {
  console.error("src に MUTANT マーカーが残っている。前回の復元が失敗している。`git diff src` を見ること。");
  process.exit(2);
}

const baseline = await buildAndTest();
if (baseline.code !== 0) {
  console.error(`baseline is not green (stage ${baseline.stage}, fail ${baseline.fail}) — refusing to mutate.`);
  if (baseline.report) console.error(baseline.report.slice(0, 6000));
  process.exit(2);
}
console.log(`baseline: green (fail ${baseline.fail})\n`);

const rows = [];
let survived = 0;
for (const m of SELECTED) {
  const path = join(ROOT, m.file);
  const original = await readFile(path, "utf8");
  const edits = m.edits ?? [{ find: m.find, replace: m.replace }];
  let mutated = original;
  let stale = null;
  for (const e of edits) {
    if (!e.replace.includes("MUTANT")) {
      stale = `replace lacks MUTANT marker`;
      break;
    }
    const n = mutated.split(e.find).length - 1;
    if (n !== 1) {
      stale = `anchor found ${n} times (need exactly 1): ${e.find.split("\n")[0].trim()}`;
      break;
    }
    mutated = mutated.replace(e.find, e.replace);
  }
  if (stale) {
    survived += 1;
    rows.push({ ...m, fail: "-", verdict: "STALE", failed: [], note: stale });
    continue;
  }
  try {
    await writeFile(path, mutated);
    const r = await buildAndTest(m.tests ? [m.tests] : GROUPS);
    const killed = r.code !== 0;
    if (!killed) survived += 1;
    rows.push({
      ...m,
      fail: r.fail,
      verdict: killed ? (r.stage === "build" ? "KILLED (build)" : "KILLED") : "SURVIVED",
      failed: r.failed,
    });
  } finally {
    // **必ず戻す。** 戻せなければ、それ自体を大声で言う。
    await writeFile(path, original);
    if ((await readFile(path, "utf8")) !== original) {
      console.error(`RESTORE FAILED for ${m.file} at ${m.id}`);
      process.exit(3);
    }
  }
}

// ---------- 表 ----------
const W = { id: 4, what: 66, rule: 46, fail: 7 };
console.log(`${pad("#", W.id)} | ${pad("変異", W.what)} | ${pad("壊した規則", W.rule)} | ${pad("fail 数", W.fail)} | KILLED/SURVIVED`);
console.log(`${"-".repeat(W.id)}-|-${"-".repeat(W.what)}-|-${"-".repeat(W.rule)}-|-${"-".repeat(W.fail)}-|----------------`);
for (const r of rows) {
  console.log(`${pad(r.id, W.id)} | ${pad(r.what, W.what)} | ${pad(r.rule, W.rule)} | ${pad(r.fail, W.fail)} | ${r.verdict}`);
}
console.log("");
for (const r of rows) {
  if (r.verdict === "KILLED" && r.failed.length > 0) {
    console.log(`${r.id}  ${r.file}  ✖ ${r.failed.slice(0, 3).join(" / ")}${r.failed.length > 3 ? ` … +${r.failed.length - 3}` : ""}`);
  } else if (r.verdict === "SURVIVED") {
    console.log(`${r.id}  ${r.file}  SURVIVED ← この規則はテストに守られていない。消さずに報告する`);
  } else if (r.verdict === "STALE") {
    console.log(`${r.id}  ${r.file}  STALE ← ${r.note}`);
  } else if (r.verdict === "KILLED (build)") {
    console.log(`${r.id}  ${r.file}  tsc が落とした（テストではなく型が殺した——変異の書き方を見直す）`);
  }
}
console.log("");

// ---------- 復元の確認 ----------
const leftover = await countMutantMarkers();
if (leftover !== 0) {
  console.error(`RESTORE FAILED — ${leftover} MUTANT marker(s) remain in src. Check \`git diff src\`.`);
  process.exit(3);
}
const after = await buildAndTest();
if (after.code !== 0) {
  console.error(`RESTORE FAILED — the tree is not green after restoring (stage ${after.stage}, fail ${after.fail}).`);
  for (const name of after.failed) console.error(`  ✖ ${name}`);
  if (after.report) console.error(after.report.slice(0, 6000));
  process.exit(3);
}
const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`restored: green (fail ${after.fail}) — MUTANT markers in src: 0`);
if (rows.length !== SELECTED.length) {
  console.error(`only ${rows.length} of ${SELECTED.length} selected mutations were run`);
  process.exit(3);
}
if (shard.count > 1) console.log(`shard ${shard.index}/${shard.count}: ${SELECTED.length} of ${MUTATIONS.length} mutations`);
console.log(
  survived === 0
    ? `all ${rows.length} mutations killed in ${secs}s`
    : `${survived} of ${rows.length} mutation(s) survived (or stale) in ${secs}s`,
);
process.exitCode = survived === 0 ? 0 : 1;
