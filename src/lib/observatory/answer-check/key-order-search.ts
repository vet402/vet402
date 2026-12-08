// ============================================================
// 答え確認（input_echo）で「送った値」を取り直すときの、キーの順番の探索（2026-12-08）。
//
// なぜ在るか。購入の行の 402（challenge_402）は jsonb で、jsonb はオブジェクトのキーを並べ直して保存する
// （短いキーから）。ランナーは受け取った 402 の **元の順番** のまま、宣言の body を JSON.stringify し、
// queryParams を Object.entries の順で足して、その sha256 を raw_response_meta に残した。
// だから jsonb から読んだ文書をそのまま規則に通すと、キーが 2 つ以上ある宣言では sha が合わず、
// 確かめられる行が sent_values_unverified に落ちていた（2026-12-08 本番・直近 300 行: 本文 115 件・クエリ 84 件が不一致、
// うち本文 111 件・クエリ 83 件はキーの並べ替えだけで元の sha に一致）。
//
// やること: 宣言のキーの並べ方（入れ子も）を試し、ランナーと同じ規則（declared-input-rules.ts）に通した文字列の
// sha256 が記録と **完全に一致** したものだけを返す。値は一切変えないので、一致した文字列は送った文字列そのもの
// （sha256 が一致する別の文字列を作れない限り）。一致しなければ null で、呼び手は従来どおり sent_values_unverified にする。
// 偽の受け入れは起きない（通すのは sha の完全一致だけ）。
//
// 同じ考えの探索は request-as-sent.ts（売り手に送る「送った要求」の組み立て直し）にもある。あちらは一度きりの道具で
// 上限 200,000。こちらは cron が毎回すべての行に当てるので、上限を小さくし、決済や DB の依存を持ち込まないために
// answer-check の中に置く（tests/answer-check-no-network.test.ts の禁止 import を守る）。
// ============================================================
import { createHash } from "node:crypto";
import { declaredRequestBodyFromDoc, declaredRequestUrlFromDoc } from "@/lib/observatory/declared-input-rules";

/**
 * 1 行・1 つの宣言（クエリか本文）あたり、試す並べ方の全体の上限（入れ子の組み合わせも 1 通りとして数える）。
 *
 * 5040 = 7!。理由:
 *   - 2026-12-08 本番の直近 300 行（本文）で、並べ替えで一致した 111 件のうち 107 件は 5040 通り以内で見つかった。
 *     残り 4 件は 5,070〜389,477 通り目、3 件は 2,000,000 通りでも見つからない（キーの並べ替え以外の差）。
 *   - 1 通りは「本文を JSON.stringify して sha256」1 回。本文の上限は 16KB（DECLARED_BODY_MAX_BYTES）なので、
 *     最悪でも 1 行あたり約 80MB の hash で止まる（実測: 300 バイト前後の本文で 5040 通り ≒ 15ms）。
 *     cron は 1 回の予算（budgetMs）の中で多くの行を回すので、1 行が予算を食い潰さない桁にする。
 *   超えたら探索をやめ、呼び手は従来どおり sent_values_unverified にする（固まらない・偽に通さない）。
 */
export const MAX_KEY_ORDER_CANDIDATES = 5040;

/** 入れ子の深さの上限（これより深いオブジェクトは読んだ順のまま）。 */
const MAX_DEPTH = 32;

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 配列の添字に見えるキー。JS のオブジェクトはこれを常に先頭に昇順で並べる（元の 402 を JSON.parse した時も同じ）ので、並べ替えない。 */
function isArrayIndexKey(k: string): boolean {
  return /^(?:0|[1-9][0-9]*)$/.test(k) && Number(k) < 2 ** 32 - 1;
}

/** 辞書順の次の並び（入力の順番を基準にした添字で回す）。遅延評価なので大きな n でも先頭から少しだけ取れる。 */
function* permutations(items: readonly string[]): Generator<string[]> {
  const n = items.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  yield idx.map((i) => items[i]!);
  while (true) {
    let i = n - 2;
    while (i >= 0 && idx[i]! >= idx[i + 1]!) i--;
    if (i < 0) return;
    let j = n - 1;
    while (idx[j]! <= idx[i]!) j--;
    [idx[i], idx[j]] = [idx[j]!, idx[i]!];
    for (let a = i + 1, b = n - 1; a < b; a++, b--) [idx[a], idx[b]] = [idx[b]!, idx[a]!];
    yield idx.map((k) => items[k]!);
  }
}

/** 文書の中の「文字列だけの配列」（JSON Schema の required など）。jsonb は配列の順番を保つので、元のキー順の手掛かりになる。 */
function stringArraysIn(doc: unknown, out: string[][] = [], depth = 0): string[][] {
  if (depth > MAX_DEPTH) return out;
  if (Array.isArray(doc)) {
    if (doc.length > 1 && doc.every((x) => typeof x === "string")) out.push(doc as string[]);
    for (const x of doc) stringArraysIn(x, out, depth + 1);
    return out;
  }
  const rec = asRecord(doc);
  if (rec) for (const v of Object.values(rec)) stringArraysIn(v, out, depth + 1);
  return out;
}

/** 試す順番: 手掛かりの並び（読んだ順・辞書順・文書の配列の順）を先に、その後に残りの全部。 */
function* keyOrders(keys: readonly string[], hints: readonly string[][]): Generator<string[]> {
  const seen = new Set<string>();
  const firsts: string[][] = [[...keys], [...keys].sort()];
  for (const h of hints) {
    const inSet = h.filter((k, i) => keys.includes(k) && h.indexOf(k) === i);
    if (inSet.length === 0) continue;
    firsts.push([...inSet, ...keys.filter((k) => !inSet.includes(k))]);
  }
  for (const o of firsts) {
    const key = JSON.stringify(o);
    if (seen.has(key)) continue;
    seen.add(key);
    yield o;
  }
  for (const o of permutations(keys)) {
    if (seen.has(JSON.stringify(o))) continue;
    yield o;
  }
}

function* productOf<T>(gens: (() => Generator<unknown>)[], build: (parts: unknown[]) => T, i = 0, acc: unknown[] = []): Generator<T> {
  if (i === gens.length) {
    yield build([...acc]);
    return;
  }
  for (const part of gens[i]!()) {
    acc.push(part);
    yield* productOf(gens, build, i + 1, acc);
    acc.pop();
  }
}

/** 値の全部の並べ方（入れ子のオブジェクトごとのキーの順番の組み合わせ）。値そのものは変えない。 */
function* keyOrderings(value: unknown, hints: readonly string[][], depth = 0): Generator<unknown> {
  if (depth > MAX_DEPTH) {
    yield value;
    return;
  }
  if (Array.isArray(value)) {
    yield* productOf(value.map((v) => () => keyOrderings(v, hints, depth + 1)), (parts) => parts);
    return;
  }
  const rec = asRecord(value);
  if (!rec) {
    yield value;
    return;
  }
  const keys = Object.keys(rec);
  const intKeys = keys.filter(isArrayIndexKey);
  const otherKeys = keys.filter((k) => !isArrayIndexKey(k));
  for (const order of keyOrders(otherKeys, hints)) {
    const ordered = [...intKeys, ...order];
    yield* productOf(
      ordered.map((k) => () => keyOrderings(rec[k], hints, depth + 1)),
      (parts) => {
        const o: Record<string, unknown> = {};
        ordered.forEach((k, i) => {
          o[k] = parts[i];
        });
        return o;
      },
    );
  }
}

/** 文書の extensions.bazaar.info.input の 1 つのキーだけを差し替えた浅い複製（元の文書は変えない）。 */
function withDeclaredInput(doc: Record<string, unknown>, key: "queryParams" | "body", value: unknown): Record<string, unknown> {
  const ext = asRecord(doc.extensions) ?? {};
  const bazaar = asRecord(ext.bazaar) ?? {};
  const info = asRecord(bazaar.info) ?? {};
  const input = asRecord(info.input) ?? {};
  return { ...doc, extensions: { ...ext, bazaar: { ...bazaar, info: { ...info, input: { ...input, [key]: value } } } } };
}

function declaredInputOf(doc: unknown): Record<string, unknown> | null {
  return asRecord(asRecord(asRecord(asRecord(asRecord(doc)?.extensions)?.bazaar)?.info)?.input);
}

export type KeyOrderSearch<T> = { found: T | null; tried: number; exhausted: boolean };

/** 宣言の本文の並べ方を探し、記録の sha256 と完全一致する本文の文字列を返す。 */
export function findDeclaredBodyBySha256(input: { document: unknown; sha256: string; max?: number }): KeyOrderSearch<string> {
  const max = input.max ?? MAX_KEY_ORDER_CANDIDATES;
  const doc = asRecord(input.document);
  const declared = declaredInputOf(doc)?.body;
  if (!doc || typeof declared !== "object" || declared === null) return { found: null, tried: 0, exhausted: false };
  const hints = stringArraysIn(doc);
  let tried = 0;
  for (const ordered of keyOrderings(declared, hints)) {
    if (tried >= max) return { found: null, tried, exhausted: true };
    tried++;
    const r = declaredRequestBodyFromDoc(withDeclaredInput(doc, "body", ordered));
    if (r.source === "declared" && sha256(r.body) === input.sha256) return { found: r.body, tried, exhausted: false };
  }
  return { found: null, tried, exhausted: false };
}

/** 宣言のクエリの並べ方を探し、記録の sha256 と完全一致する足したクエリ文字列を返す。 */
export function findDeclaredQueryBySha256(input: { resourceUrl: string; document: unknown; sha256: string; max?: number }): KeyOrderSearch<string> {
  const max = input.max ?? MAX_KEY_ORDER_CANDIDATES;
  const doc = asRecord(input.document);
  const declared = declaredInputOf(doc)?.queryParams;
  if (!doc || asRecord(declared) === null) return { found: null, tried: 0, exhausted: false };
  const hints = stringArraysIn(doc);
  let tried = 0;
  for (const ordered of keyOrderings(declared, hints)) {
    if (tried >= max) return { found: null, tried, exhausted: true };
    tried++;
    const r = declaredRequestUrlFromDoc({ resourceUrl: input.resourceUrl, document: withDeclaredInput(doc, "queryParams", ordered) });
    if (r.source === "declared" && r.query !== null && sha256(r.query) === input.sha256) return { found: r.query, tried, exhausted: false };
  }
  return { found: null, tried, exhausted: false };
}
