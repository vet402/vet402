// ============================================================
// BLOCK と出た掲載の売り手に、理由・直し方・何で外れるかを 1 か所で答える文（2026-12-29・純関数）。
// 判定はここで作らない。/api/v1/check の reasons のうち BLOCK を決めた物（effect = sets_block）だけを読む。
// 売り手が付けた鍵の名は、形を絞って配列にだけ出す（keyList）。文の中には混ぜない。
// 外れる条件は判定の規則のとおり（src/lib/decision/rules-text.ts）: L2 は後の配達が置き換え、L0 は通ったプローブが置き換える。
// 理由の印の無い古い行だけは、判定が今の目録で読み直す（legacyL2SchemaOf）ので、宣言を変えるだけで外れる事がある。
// 宣言は購入の後に変わりうるので、「この URL が今こう宣言している」とは書かず、「比べた宣言」と書く。
// 入口: blockFixesOf、blockFixMarkdown、l2KeyReadingOf、probeDetailShown。
// ============================================================
import { catalogDeclarationHash, declaredOutputOf, legacyL2SchemaOf } from "@/lib/observatory/l2-check";
import { SITE_URL } from "@/lib/site-url";

/** 出力の照合の 1 回分。declared と arrived は、比べた宣言が分かる時だけ入る。 */
export type L2KeyReading = {
  attemptedAt: string;
  missing: string[];
  declared: string[] | null;
  arrived: string[] | null;
  /** 答えが JSON の配列だった。鍵は最上位で探すので、配列には 1 つも無い。 */
  answerWasList: boolean;
  /** 理由の印の無い古い行。判定は今の目録で読み直す（Content-Type が JSON の行だけ。legacyL2SchemaOf と同じ）。 */
  readAgain: boolean;
};

export type BlockFix = {
  code: string;
  reason: string;
  /** 名前つきの鍵の並び。値は keyList の形。 */
  keys: { label: string; list: string }[];
  fix: string;
  clears: string;
};

type Reason = { code: string; text: string; effect: string };
export type BlockCheck = { recommendation: string | null; reasons?: readonly Reason[] | null };

export const FREE_REMEASURE_URL = `${SITE_URL}/sellers/plan#free-remeasure`;
const KEY_SHAPE = /^[A-Za-z0-9_.-]{1,40}$/;
const KEYS_SHOWN = 10;

/** 売り手が付けた鍵の名を、JSON の配列で出す。形の違う名と 10 個を越えた分は、数だけ言う。 */
export function keyList(names: readonly string[]): string {
  if (names.length === 0) return "none";
  const shown = names.filter((n) => KEY_SHAPE.test(n)).slice(0, KEYS_SHOWN);
  const rest = names.length - shown.length;
  if (shown.length === 0) return `${rest} (names not shown)`;
  return `${JSON.stringify(shown).replace(/","/g, '", "')}${rest > 0 ? ` and ${rest} more` : ""}`;
}

/** 保存した L2 の記録から鍵を読む。欠けた鍵の記録が無ければ null。 */
export function l2KeyReadingOf(row: { attemptedAt: Date; l2: unknown; bodyHead: string | null; contentType: string | null; declaredSchema: unknown }): L2KeyReading | null {
  const l2 = (typeof row.l2 === "object" && row.l2 !== null ? row.l2 : {}) as { missing?: unknown; declarationHash?: unknown; reason?: unknown };
  const stored = Array.isArray(l2.missing) ? l2.missing.filter((k): k is string => typeof k === "string") : [];
  // 理由の印の無い古い行は、判定と同じ読み直しを通す。
  const missing = legacyL2SchemaOf({ l2Schema: "mismatch", l2Reason: typeof l2.reason === "string" ? l2.reason : null, missing: stored, bodyHead: row.bodyHead, contentType: row.contentType, declaredSchema: row.declaredSchema }).missing ?? [];
  if (missing.length === 0) return null;
  const answerWasList = (row.bodyHead ?? "").trimStart().startsWith("[");
  // 配列の答えには鍵が無いので、求めた鍵の全部が欠けている。ほかは、比べた宣言が今の目録と同じ物の時だけ分かる。
  const hash = catalogDeclarationHash(row.declaredSchema);
  const catalog = hash !== null && hash === l2.declarationHash ? declaredOutputOf(row.declaredSchema).requiredKeys : null;
  const declared = answerWasList ? missing : catalog && missing.every((k) => catalog.includes(k)) ? catalog : null;
  return { attemptedAt: row.attemptedAt.toISOString(), missing, declared, arrived: declared ? declared.filter((k) => !missing.includes(k)) : null, answerWasList, readAgain: !l2.reason && (row.contentType?.includes("json") ?? false) };
}

const PRICE_DETAIL = /^Declared (\d{1,40}|any amount) of ([\w.…]{1,60}|any asset); the 402 offered (\d{1,40} of [\w.…]{1,60}(?:, \d{1,40} of [\w.…]{1,60}){0,7})\.$/;
const HTTP_DETAIL = /^HTTP \d{3} instead of 402 to an unpaid [A-Z]{1,10}\./;

/** 無料のプローブが落ちた理由のうち、数と短い住所だけで書けている物。ほかの形は売り手の文字が混ざりうるので出さない。 */
export function probeDetailShown(detail: string | null | undefined): string | null {
  const price = PRICE_DETAIL.exec(detail ?? "");
  if (price) return `The catalog declares ${price[1]} base units of ${price[2]}. The 402 asked for ${price[3]}.`;
  return HTTP_DETAIL.exec(detail ?? "")?.[0] ?? null;
}

const REMEASURE = `Ask for a free re-measure at ${FREE_REMEASURE_URL}. A person reads new requests each day. vet402 promises no date and no result.`;
const STILL_WARN = "Other reasons on the record can still keep the verdict at WARN.";

function mismatchFix(keys: L2KeyReading | null): Omit<BlockFix, "code"> {
  const alone = !keys
    ? ""
    : keys.readAgain
      ? " vet402 reads this older purchase against the output in the catalog entry now, so a changed entry can clear it without a new purchase."
      : " A change on your side alone does not clear it.";
  const clears = `This reason clears when vet402 pays again and the new answer fits the output you declare then.${alone} A purchase that brings no answer leaves it in place. ${STILL_WARN} ${REMEASURE}`;
  if (!keys) {
    return {
      reason: "vet402 paid and an answer arrived, but it lacked output keys that the declaration vet402 compared it with requires. The names are not on this page.",
      keys: [],
      fix: `Read facts.l2.missing_keys at ${SITE_URL}/api/v1/resources/<resource id>/decision. Return those keys at the top level of the answer, or take them out of the output you declare.`,
      clears,
    };
  }
  const n = keys.missing.length;
  const day = keys.attemptedAt.slice(0, 10);
  const lists = [
    ...(keys.declared ? [{ label: "Declared", list: keyList(keys.declared) }] : []),
    ...(keys.arrived ? [{ label: "Arrived at the top level", list: keyList(keys.arrived) }] : []),
    { label: "Missing", list: keyList(keys.missing) },
  ];
  if (keys.answerWasList) {
    return {
      reason: `vet402 paid on ${day} and an answer arrived. It was a JSON list, and the declaration vet402 compared it with requires ${n} ${n === 1 ? "key" : "keys"}. vet402 looks for the keys at the top level, and a list has none there. The items inside the list were not compared.`,
      keys: lists,
      fix: "Declare the output as a list, in the 402 and in the catalog entry. Or answer with one JSON object that has these keys at the top level.",
      clears,
    };
  }
  return {
    reason: `vet402 paid on ${day} and an answer arrived without ${n} output ${n === 1 ? "key" : "keys"} that the declaration vet402 compared it with requires.`,
    keys: lists,
    fix: "Return each missing key at the top level of the answer. null counts as present. Or take the key out of the output you declare, in the 402 and in the catalog entry.",
    clears,
  };
}

function otherFix(r: Reason, endpointId: string, probeDetail: string | null): Omit<BlockFix, "code"> {
  if (r.code === "l0_fail") {
    return {
      reason: `${r.text}${probeDetail ? ` ${probeDetail}` : ""}`,
      keys: [],
      fix: `Test the 402 for free with GET ${SITE_URL}/api/v1/diagnose?url=<encoded URL>&method=<GET or POST>. It names each part that failed and how to fix it.`,
      clears: `A free probe that passes clears this reason, with no purchase. To put this listing first in the next probe run, POST {"endpointId":"${endpointId}"} to ${SITE_URL}/api/v1/observatory/requests. ${STILL_WARN}`,
    };
  }
  if (r.code === "l1_paid_not_delivered") {
    return {
      reason: `${r.text} vet402 counted two or more of these after the last delivery.`,
      keys: [],
      fix: "Answer the paid request with HTTP 200 and the content in the body. A 202 Accepted does not count as a delivery by itself.",
      clears: `A newer paid test that delivers clears this reason. ${STILL_WARN} ${REMEASURE}`,
    };
  }
  return { reason: r.text, keys: [], fix: `vet402 has no fix step for this reason. Its meaning is at ${SITE_URL}/docs/api#reason-codes`, clears: `If the record is wrong, use "Dispute this record" on ${SITE_URL}/observatory/e/${endpointId}. A person reads it and replies.` };
}

/** BLOCK を決めた理由ごとに 1 件。BLOCK でなければ空。 */
export function blockFixesOf(input: { check: BlockCheck | null; endpointId: string; keys: L2KeyReading | null; probeDetail?: string | null }): BlockFix[] {
  if (input.check?.recommendation !== "BLOCK") return [];
  return (input.check.reasons ?? [])
    .filter((r) => r.effect === "sets_block")
    .map((r) => ({ code: r.code, ...(r.code === "l2_mismatch" ? mismatchFix(input.keys) : otherFix(r, input.endpointId, probeDetailShown(input.probeDetail))) }));
}

/** 文字の版。1 件を 1 段落分の行にする。 */
export function blockFixMarkdown(fixes: readonly BlockFix[], indent = ""): string {
  return fixes
    .map((f) => [`Why: ${f.reason}`, ...f.keys.map((k) => `${k.label}: ${k.list}`), `Fix: ${f.fix}`, `When it clears: ${f.clears}`].map((l) => `${indent}- ${l}`).join("\n"))
    .join("\n\n");
}
