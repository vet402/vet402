// ============================================================
// L2（支払い付き応答と、カタログが宣言した出力の一致）の判定。2026-09-29（監査 6 周目）に l1-runner.ts から分けた。
//
// 判定の読み手（src/lib/decision/seller-facts.ts）が、支払いのモジュールを読み込まずに同じ規則で古い行を
// 読み直せるように、ここは純関数と定数だけを置く（DB も fetch も読まない）。
//
// 2026-09-29 の計器の誤り: l1-runner は支払い付き応答の本文の先頭 16,000 バイトしか読まず、長い JSON は閉じないまま
// JSON.parse に渡っていた。読めない本文は mismatch になり、しかも宣言した必須キーを全部「欠けた」と記録していた。
// 本番（SELECT のみ）: L2 = mismatch の 711 行のうち、先頭 500 文字が `{` で始まり 500 文字を超える行が 660 行。
// 欠けたキーを記録した 77 出品（公開の判定で BLOCK）のうち 70 出品はこの形で、うち 34 出品は「欠けた」はずの
// キーが先頭 500 文字に実際に入っていた（売り手への冤罪）。直したこと:
//   1. 読む上限を 256 KiB に上げ、超えた本文は判定しない（not_checked・body_over_cap）。本文の読み取りが途中で
//      落ちた応答も、1 バイト以上受け取っていれば判定しない（body_timeout / body_read_error）。数えるのは生のバイト。
//   2. JSON として読めない本文からは欠けたキーを作らない。最後まで読めた本文が JSON として読めない（閉じていない等）
//      のは売り手の不具合なので mismatch（unparseable・欠けたキーは空＝判定は l2_mismatch_unexplained の WARN）。
//   3. 印（reason）の無い古い行は legacyL2SchemaOf で読み直す（判定・記録頁・export.csv の l2_reading が使う）。no_declaration で
//      402 のバイナリ宣言と answerCheck の binary_kind pass・exact が揃う行は l2ReadingOf が match と読む（2026-12-24.3）。
//      not_checked にするのは、切れた証拠（記録した欠けたキーが、保存した本文の頭の最上位に見える）がある行と、欠けたキーの
//      記録が無く JSON の本文が保存した頭より長い行（切れたのか壊れていたのか区別できない・2026-11-02.2）。
// ============================================================
import { createHash } from "node:crypto";

/**
 * 支払い付き応答の本文を読む上限（バイト）。2026-09-29 まで 16,000 だった。上限そのものは残す
 * （readBodyCapped の目的＝敵対的な巨大本文でメモリを食わせない）。読む時間は要求の timeoutMs が本文の読み取りまで覆う。
 */
export const L1_PAID_BODY_CAP_BYTES = 256 * 1024;
/** 上限の変更が本番に載る日（UTC）。これより前の行は 16,000 バイトで読んだ行。 */
export const L1_PAID_BODY_CAP_RAISED_ON = "2026-09-29";
/** 16,000 バイトで読んでいた頃の上限（古い行を説明する側が使う）。 */
export const L1_LEGACY_PAID_BODY_CAP_BYTES = 16_000;
/** L0 の BODY_OVER_CAP_REASON（l0-probe.ts）と同じ語。 */
export const L1_BODY_OVER_CAP_REASON = "body_over_cap" as const;
/** raw_response_meta.bodyHead に残す本文の先頭の長さ（JS の文字数・l1-runner の slice(0, 500)）。 */
export const BODY_HEAD_CHARS = 500;

/** L2 を判定しなかった理由（本文を読み切れなかった）。 */
export type L2NotCheckedReason =
  | typeof L1_BODY_OVER_CAP_REASON
  | "body_timeout"
  | "body_read_error"
  | "legacy_body_cut"
  | "legacy_no_evidence"
  /** 2026-12-09 監査 4 回目: 202 の後に取りに行った結果が、包みを 1 段開いても宣言と合わない（売り手を BLOCK しない）。 */
  | "async_result_shape_unverified"
  /** 2027-01-01.1: 兄弟目録の読み取りが失敗・遅延した（購入は保存・影は not_checked）。 */
  | "catalog_read_failed";
/**
 * L2 の判定が何で決まったか（raw_response_meta.l2.reason・2026-09-29 から）。これより前の行には無い。
 *   not_json_content_type  必須キーを宣言しているのに Content-Type が JSON でない（mismatch）
 *   not_json_body          Content-Type は JSON だが、本文が JSON の頭（{ か [）ですらない（mismatch）
 *   unparseable            最後まで読めた本文が JSON の頭で始まるが JSON として読めない（閉じていない等。mismatch）
 *   not_object             JSON だがオブジェクトでも配列でもない（数値・文字列・null。mismatch）
 *   missing_keys           JSON として読め、宣言した必須キーが欠けている（mismatch・欠けたキーを記録）
 *   body_over_cap          本文が上限を超えた（not_checked）
 *   body_timeout / body_read_error  本文を 1 バイト以上受け取った後で時間切れ・切断（not_checked）
 *   legacy_body_cut        古い行の読み直しで、切れた証拠がある（not_checked・legacyL2SchemaOf だけが返す）
 *   legacy_no_evidence     古い行の読み直しで、切れたのか壊れていたのか区別できない（not_checked・同じ）
 */
export type L2Reason =
  | "not_json_content_type"
  | "not_json_body"
  | "not_object"
  | "missing_keys"
  | "unparseable"
  | L2NotCheckedReason;

/**
 * raw_response_meta.l2 の形（seller-facts.ts の parseL2Detail が読む。reason は 2026-09-29 から）。
 * declarationSource は mismatch の行に必ず付ける（2026-11-12。live_402 か catalog）。
 */
export type L2Detail = {
  missing: string[];
  declarationHash: string | null;
  responseHash: string;
  reason: L2Reason | L2BinaryReason | null;
  declarationSource?: Exclude<L2DeclarationSource, null>;
  liveOutputExample?: { exampleHash: string | null } | null;
  /** 2026-12-30: 購入の時の目録の必須の印（catalogRequiredMarks）。欠けたキーを記録した mismatch の行だけ。null は読み切れない。 */
  catalogRequired?: string[] | null;
  /** 2027-01-01.1: 同じ resource_key の兄弟目録宣言への影の照合（購入の行だけ）。 */
  catalogSibling?: {
    declarationHash: string | null;
    status: string;
    reason: L2Reason | null;
    missing: string[];
  } | null;
  binary?: {
    declaredMediaType: string;
    detectedKind: string | null;
    exact: boolean;
    contentTypeAgrees: boolean | null;
  };
};

/** カタログが出力を宣言しているか（必須キーか example の properties）。 */
export function catalogDeclaresOutput(declaredSchema: unknown): boolean {
  if (declaredSchema === null || declaredSchema === undefined) return false;
  const { requiredKeys, exampleProps } = declaredOutputOf(declaredSchema);
  return requiredKeys.length > 0 || exampleProps !== null;
}

/** 必須の印を required だけでは読み切れない schema の語。 */
const REQUIRED_MARK_COMBINATORS = ["$ref", "allOf", "anyOf", "oneOf", "if"] as const;

/** 出力の schema の 1 節から必須の印を読む。読み切れない形（参照・組み合わせ・配列でない required）は null。 */
function requiredMarksOf(node: unknown): string[] | null {
  const plain = asPlain(node);
  if (!plain || REQUIRED_MARK_COMBINATORS.some((k) => k in plain)) return null;
  if (plain.required === undefined) return [];
  if (!Array.isArray(plain.required) || !plain.required.every((k): k is string => typeof k === "string")) return null;
  return plain.required;
}

/**
 * 目録が出力に付けた必須の印。出力の宣言が無い・読み切れない時は null。
 * 購入の時に raw_response_meta.l2.catalogRequired へ残す（l1-runner）。目録は後から変わる。
 */
export function catalogRequiredMarks(catalogDeclaredSchema: unknown): string[] | null {
  if (!catalogDeclaresOutput(catalogDeclaredSchema)) return null;
  const output = asPlain(asPlain(asPlain(catalogDeclaredSchema)?.properties)?.output);
  if (!output || REQUIRED_MARK_COMBINATORS.some((k) => k in output)) return null;
  return requiredMarksOf(asPlain(output.properties)?.example);
}

/**
 * 2026-12-30.1: 欠けたキーが全部 402 の見本にあり、どこにも必須の印が無いか。全部がそろう時だけ true。
 *   1. 照合に使った宣言が 402 の見本（declarationHash が exampleHash と同じ）で、欠けたキーが全部その見本にある。
 *   2. 目録の必須の印に欠けたキーが無い。購入の時の記録（catalogRequired）があればそれを、無ければ今の目録を読む。
 *   3. 購入の時の 402 の schema の必須の印にも無い（その節が無い 402 は、印が無いと読む）。
 *   4. どちらの必須のキーも見本にある。見本に無い必須のキーは照合で見ていないので、欠けたかどうか分からない。
 * 分からない時は false（今までの読み方のまま）。
 */
export function missingKeysOnlyInExample(
  l2Detail: Pick<L2Detail, "declarationHash" | "liveOutputExample" | "catalogRequired"> | null | undefined,
  missingKeys: readonly string[] | null | undefined,
  catalogDeclaredSchema: unknown,
  live402: { outputNode: unknown; example: unknown } | null | undefined,
): boolean {
  if (!missingKeys || missingKeys.length === 0) return false;
  const declHash = l2Detail?.declarationHash ?? null;
  const exampleHash = l2Detail?.liveOutputExample?.exampleHash ?? null;
  if (!declHash || declHash !== exampleHash) return false;
  const example = asPlain(live402?.example);
  if (!example || !missingKeys.every((k) => Object.hasOwn(example, k))) return false;
  const catalog = l2Detail?.catalogRequired === undefined ? catalogRequiredMarks(catalogDeclaredSchema) : l2Detail.catalogRequired;
  const live = live402?.outputNode == null ? [] : requiredMarksOf(live402.outputNode);
  if (!catalog || !live) return false;
  return [...catalog, ...live].every((k) => !missingKeys.includes(k) && Object.hasOwn(example, k));
}

export type L2RequiredKeys = "none" | "some" | "unknown";

export function catalogDeclarationHash(declaredSchema: unknown): string | null {
  if (declaredSchema === null || declaredSchema === undefined) return null;
  try {
    const json = JSON.stringify(declaredSchema);
    return typeof json === "string" ? createHash("sha256").update(json, "utf8").digest("hex") : null;
  } catch {
    return null;
  }
}

/**
 * 兄弟行の目録が null のとき、購入行に残った declarationHash が 402 の見本か outputSchema か。
 * exampleHash が無いときは種類が決められないので unknown。
 */
export function siblingL2CheckedDeclarationWhenSiblingCatalogNull(
  l2Detail: Pick<L2Detail, "declarationHash" | "liveOutputExample"> | null | undefined,
): "example" | "live_schema" | "unknown" | null {
  const declHash = l2Detail?.declarationHash ?? null;
  if (!declHash) return null;
  const exampleHash = l2Detail?.liveOutputExample?.exampleHash ?? null;
  if (exampleHash === null) return "unknown";
  if (declHash === exampleHash) return "example";
  return "live_schema";
}

/**
 * 目録が出力を宣言しているとき、兄弟の配達で記録された L2 照合の宣言が、この目録の必須キーをすべて含むか。
 * true = conform に足せる。false = 食い違い。null = 判断できない（not_checked のまま）。
 */
export function catalogRequiredKeysCoveredBySiblingL2(
  catalogDeclaredSchema: unknown,
  l2Detail: Pick<L2Detail, "declarationHash" | "liveOutputExample" | "catalogSibling"> | null | undefined,
  siblingCatalogDeclaredSchema: unknown,
): boolean | null {
  if (!catalogDeclaresOutput(catalogDeclaredSchema)) return true;
  const { requiredKeys: catalogRequired } = declaredOutputOf(catalogDeclaredSchema);
  if (catalogRequired.length === 0) return true;
  const declHash = l2Detail?.declarationHash ?? null;
  if (!declHash) return null;
  const catHash = catalogDeclarationHash(catalogDeclaredSchema);
  if (catHash !== null && declHash === catHash) return true;
  const sibHash = catalogDeclarationHash(siblingCatalogDeclaredSchema);
  if (sibHash !== null && declHash === sibHash) {
    const { requiredKeys: sibRequired } = declaredOutputOf(siblingCatalogDeclaredSchema);
    return catalogRequired.every((k) => sibRequired.includes(k));
  }
  const siblingCatalogMissing =
    siblingCatalogDeclaredSchema === null || siblingCatalogDeclaredSchema === undefined;
  if (siblingCatalogMissing) {
    // 402 の output schema での照合は、この出品自身を買ったときと同じ宣言（402 が先・目録は予備）。
    return siblingL2CheckedDeclarationWhenSiblingCatalogNull(l2Detail) === "live_schema" ? true : null;
  }
  return null;
}

/**
 * match の行だけ: 宣言に必須キーがあったか（/check と記録頁が同じ関数を使う）。
 *   exampleHash と declarationHash が同じ: カタログが出力を宣言していれば some、していなければ none。
 *   カタログ宣言のハッシュと同じ: requiredKeys が 0 なら none、それ以外 some。
 *   それ以外 unknown（conform でも l2_conform_no_required_keys は付けない）。
 * 購入時のカタログが出力を宣言していたかは行に残っていない。必須キー数は今のカタログで決める。購入時は宣言していて
 * 後で消えた行は "none"（keys unverified）になりうる。言い控えの側に倒れる。購入時の必須キー数を行へ残す変更は別作業。
 */
export function l2RequiredKeysOf(
  row: {
    l2Detail?: Pick<L2Detail, "declarationHash" | "liveOutputExample"> | null;
    l2Reading?: string | null;
  },
  catalogDeclaredSchema: unknown,
): L2RequiredKeys {
  const reading = row.l2Reading ?? null;
  if (reading !== "match") return "unknown";
  const declHash = row.l2Detail?.declarationHash ?? null;
  if (!declHash) return "unknown";
  const exampleHash = row.l2Detail?.liveOutputExample?.exampleHash ?? null;
  if (exampleHash !== null && declHash === exampleHash) {
    return catalogDeclaresOutput(catalogDeclaredSchema) ? "some" : "none";
  }
  const catHash = catalogDeclarationHash(catalogDeclaredSchema);
  if (catHash !== null && declHash === catHash) {
    const { requiredKeys } = declaredOutputOf(catalogDeclaredSchema);
    return requiredKeys.length === 0 ? "none" : "some";
  }
  return "unknown";
}

/** 記録頁の L2 表示語（export の l2_reading は変えない）。match かつ必須キー 0 なら match (no required keys)。 */
export function l2ReadingLabelOf(
  l2Reading: string | null,
  row: Parameters<typeof l2RequiredKeysOf>[0],
  catalogDeclaredSchema: unknown,
): string | null {
  if (l2Reading === null) return null;
  if (l2Reading === "match" && l2RequiredKeysOf({ ...row, l2Reading }, catalogDeclaredSchema) === "none") {
    return "match (no required keys)";
  }
  return l2Reading;
}

/** 記録頁の L2_GLOSS 用（match (no required keys) の 1 文）。 */
export const L2_MATCH_NO_REQUIRED_KEYS_GLOSS =
  "the declaration vet402 used marks no key as required, so vet402 checked that the response parsed as a JSON object or array, not which keys it carries";

/** 本文の読み取りの失敗が時間切れ（AbortController の abort・タイムアウト）か。 */
export function isTimeoutError(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "AbortError" || name === "TimeoutError";
}

/**
 * 読んだ本文（上限 + 1 バイトまで）から、L2 に渡す本文・記録するバイト数・読み切れたかを出す。純関数。
 * `rawBytes` は受け取った生のバイト数（readBodyCappedDetailed の bytes）。`failure` は本文の読み取りの失敗（無ければ null）。
 * 失敗しても 0 バイトなら従来どおり空の本文として扱う（incomplete は null）。
 */
export function paidBodyReadOf(
  text: string,
  rawBytes: number,
  failure: unknown | null,
): { body: string; bytes: number; incomplete: L2NotCheckedReason | null } {
  if (rawBytes > L1_PAID_BODY_CAP_BYTES) {
    return { body: text, bytes: L1_PAID_BODY_CAP_BYTES, incomplete: L1_BODY_OVER_CAP_REASON };
  }
  if (failure !== null && failure !== undefined && rawBytes > 0) {
    return { body: text, bytes: rawBytes, incomplete: isTimeoutError(failure) ? "body_timeout" : "body_read_error" };
  }
  return { body: text, bytes: rawBytes, incomplete: null };
}

/**
 * 行の raw_response_meta.l2.declarationSource（2026-10-20、値は 2026-11-12 に短くした）。
 * live_402 は売り手の今の 402（challenge の outputSchema、無ければ見本）。
 * catalog は CDP Bazaar のカタログ。どちらも無ければ null。
 */
export type L2DeclarationSource = "live_402" | "catalog" | null;

/** カタログの schema（v1 形）の output から、必須キーと例のプロパティを取り出す。見本は見ない。 */
function catalogOutputOf(declaredSchema: unknown): { requiredKeys: string[]; exampleProps: Record<string, unknown> | null } {
  const schema = typeof declaredSchema === "object" && declaredSchema !== null ? (declaredSchema as Record<string, unknown>) : null;
  // The catalog schema wraps input/output; the OUTPUT declaration is what the
  // response must honor.
  const props = (schema?.properties ?? null) as Record<string, unknown> | null;
  const output = (props?.output ?? null) as Record<string, unknown> | null;
  const outputProps = (output?.properties ?? null) as Record<string, unknown> | null;
  const example = asPlain(outputProps?.example ?? null);
  if (example) {
    const fromExample = readOutputNode(example);
    if (fromExample.requiredKeys.length > 0 || fromExample.exampleProps) {
      return { requiredKeys: fromExample.requiredKeys, exampleProps: fromExample.exampleProps };
    }
  }
  // 2026-11-17: 見本の無いカタログに宣言を新しく作ることはしない（今まで no_declaration だった掲載に新しい不一致を生まない）。
  return { requiredKeys: [], exampleProps: null };
}

/** 第三者の値を、空でないプレーンなオブジェクトとしてだけ受け取る。配列・null・プリミティブ・空は不可。 */
function usableLiveExample(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return null;
  const rec = v as Record<string, unknown>;
  if (Object.keys(rec).length === 0) return null;
  try {
    const json = JSON.stringify(rec);
    // toJSON がオブジェクト以外を返す、循環、空に潰れるものは使わない。
    if (typeof json !== "string" || !json.startsWith("{") || json === "{}") return null;
  } catch {
    return null;
  }
  return rec;
}

function asPlain(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return null;
  return v as Record<string, unknown>;
}

/** 1 文書から extensions.bazaar.info.output.example を取る。途中がオブジェクトでなければ null。 */
function exampleFromDoc(doc: unknown): Record<string, unknown> | null {
  const root = asPlain(doc);
  if (!root) return null;
  const extensions = asPlain(root.extensions);
  if (!extensions) return null;
  const bazaar = asPlain(extensions.bazaar);
  if (!bazaar) return null;
  const info = asPlain(bazaar.info);
  if (!info) return null;
  const output = asPlain(info.output);
  if (!output) return null;
  return usableLiveExample(output.example);
}

function jsonFromText(text: string): unknown | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function paymentRequiredHeader(headers: { get(name: string): string | null } | null | undefined): string | null {
  try {
    if (!headers || typeof headers.get !== "function") return null;
    const v = headers.get("PAYMENT-REQUIRED");
    return typeof v === "string" && v !== "" ? v : null;
  } catch {
    return null;
  }
}

/** base64 JSON として読めたか。読めた値は null でも「ヘッダの文書がある」。 */
function jsonFromBase64(b64: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(Buffer.from(b64, "base64").toString("utf8")) };
  } catch {
    return { ok: false };
  }
}

/**
 * 無払いの 402 から出力の見本を取る。parseChallenge と同じ順で、支払いモジュールは読まない
 * （このファイルは判定の読み手も import する）。PAYMENT-REQUIRED ヘッダの base64 JSON に見本が
 * あればそれ。無ければ（読めない・見本が無い）本文 JSON の見本。どちらも同じ 402 応答の文書。
 * 返すのは空でないプレーンなオブジェクトだけ。それ以外は null。例外は出さない。
 */
export function liveOutputExampleOf(input: {
  bodyText?: unknown;
  headers?: { get(name: string): string | null } | null;
}): Record<string, unknown> | null {
  try {
    const headerB64 = paymentRequiredHeader(input.headers);
    if (headerB64 !== null) {
      const headerDoc = jsonFromBase64(headerB64);
      const fromHeader = headerDoc.ok ? exampleFromDoc(headerDoc.value) : null;
      if (fromHeader) return fromHeader;
    }
    // ヘッダに見本が無ければ本文を見る。どちらも同じ 402 応答の文書。
    if (typeof input.bodyText === "string" && input.bodyText !== "") {
      const bodyDoc = jsonFromText(input.bodyText);
      if (bodyDoc !== undefined) return exampleFromDoc(bodyDoc);
    }
    return null;
  } catch {
    return null;
  }
}

function stringKeys(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : [];
}

type LiveSchemaParts = {
  requiredKeys: string[];
  exampleProps: Record<string, unknown> | null;
  sample: Record<string, unknown> | null;
};

/** output ノードから、必須キー・プロパティのスキーマ・見本値を分ける。空の properties は宣言にしない。 */
const JSON_SCHEMA_DOC_KEYS = new Set([
  "$schema", "$id", "$ref", "$defs", "definitions", "type", "title", "description", "properties", "required",
  "additionalProperties", "example", "examples", "items", "enum", "format", "default", "nullable",
]);

/** 見本が JSON Schema の文書か（項目がすべて Schema の語・type が "object"・properties がオブジェクト）。 */
function looksLikeJsonSchemaDoc(node: Record<string, unknown>): boolean {
  const keys = Object.keys(node);
  if (keys.length === 0 || !keys.every((k) => JSON_SCHEMA_DOC_KEYS.has(k))) return false;
  if (!asPlain(node.properties)) return false;
  return node.type === "object" || Array.isArray(node.required);
}

function readOutputNode(output: Record<string, unknown>): LiveSchemaParts {
  const none: LiveSchemaParts = { requiredKeys: [], exampleProps: null, sample: null };
  const requiredKeys = stringKeys(output.required);
  const props = asPlain(output.properties);
  const exampleProps = props && Object.keys(props).length > 0 ? props : null;
  const exampleNode = output.example;
  const exampleSchema = asPlain(exampleNode);
  const exampleLooksLikeSchema = !!exampleSchema && (Array.isArray(exampleSchema.required) || !!asPlain(exampleSchema.properties));
  if (exampleLooksLikeSchema && exampleSchema) {
    const fromExample = stringKeys(exampleSchema.required);
    const exampleSchemaProps = asPlain(exampleSchema.properties);
    const exampleSchemaPropsOrNull = exampleSchemaProps && Object.keys(exampleSchemaProps).length > 0 ? exampleSchemaProps : null;
    if (fromExample.length > 0 || exampleSchemaPropsOrNull) {
      return { requiredKeys: fromExample, exampleProps: exampleSchemaPropsOrNull, sample: null };
    }
  }
  const sample = exampleLooksLikeSchema ? null : usableLiveExample(exampleNode);
  if (requiredKeys.length > 0 || exampleProps) return { requiredKeys, exampleProps, sample };
  if (sample) return { requiredKeys: [], exampleProps: null, sample };
  return none;
}

/**
 * challenge の outputSchema（v1 の accepts[].outputSchema、またはカタログと同じ v1 形）から宣言を取る。
 * 必須キーかプロパティが取れればそれを返す。取れず output.example が見本なら sample に載せる。
 */
function declarationFromOutputSchema(outputSchema: unknown): LiveSchemaParts {
  const none: LiveSchemaParts = { requiredKeys: [], exampleProps: null, sample: null };
  const asCatalog = catalogOutputOf(outputSchema);
  if (asCatalog.requiredKeys.length > 0 || asCatalog.exampleProps) {
    return { requiredKeys: asCatalog.requiredKeys, exampleProps: asCatalog.exampleProps, sample: null };
  }
  const root = asPlain(outputSchema);
  if (!root) return none;
  const wrapped = asPlain(root.output);
  const output = wrapped ?? (root.required !== undefined || root.properties !== undefined || root.example !== undefined ? root : null);
  if (!output) return none;
  return readOutputNode(output);
}

function outputSchemaFromDoc(doc: unknown): unknown | null {
  const root = asPlain(doc);
  if (!root || !Array.isArray(root.accepts)) return null;
  for (const accept of root.accepts) {
    const rec = asPlain(accept);
    if (!rec || rec.outputSchema == null) continue;
    const parsed = declarationFromOutputSchema(rec.outputSchema);
    if (parsed.requiredKeys.length > 0 || parsed.exampleProps || parsed.sample) return rec.outputSchema;
  }
  return null;
}

/**
 * 無払いの 402 から challenge の outputSchema を取る。liveOutputExampleOf と同じ順
 * （PAYMENT-REQUIRED ヘッダ、無ければ本文）。宣言として使えるものだけ返す。例外は出さない。
 */
export function liveOutputSchemaOf(input: {
  bodyText?: unknown;
  headers?: { get(name: string): string | null } | null;
}): unknown | null {
  try {
    const headerB64 = paymentRequiredHeader(input.headers);
    if (headerB64 !== null) {
      const headerDoc = jsonFromBase64(headerB64);
      const fromHeader = headerDoc.ok ? outputSchemaFromDoc(headerDoc.value) : null;
      if (fromHeader) return fromHeader;
    }
    if (typeof input.bodyText === "string" && input.bodyText !== "") {
      const bodyDoc = jsonFromText(input.bodyText);
      if (bodyDoc !== undefined) return outputSchemaFromDoc(bodyDoc);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 見本だけの outputSchema は、見本を当てられる応答のときだけ宣言にする。
 * 必須キーかプロパティがある outputSchema は Content-Type に関係なく残す。
 */
function outputSchemaForCheck(outputSchema: unknown, exampleApplies: boolean): unknown {
  if (outputSchema == null) return null;
  if (exampleApplies) return outputSchema;
  const parsed = declarationFromOutputSchema(outputSchema);
  if (parsed.requiredKeys.length > 0 || parsed.exampleProps) return outputSchema;
  return null;
}

/**
 * 見本を当てられる応答か（2026-10-20 点検 中1・中3・中4）。見本は 1 個の JSON 値の見本なので、
 * Content-Type が JSON を名乗り、ストリーム（NDJSON・JSON Lines・json-seq・SSE）でなく、本文が空でないときだけ当てる。
 * 当てないときは見本が無いのと同じ（no_declaration・declarationSource null）。売り手を見本で責める経路を狭くする。
 */
export function liveExampleApplies(bodyText: string, contentType: string | null): boolean {
  // 大文字小文字は下の Content-Type 判定（includes("json")）と同じに区別する（点検 2 周目 低）。
  if (!contentType || !contentType.includes("json")) return false;
  if (/ndjson|jsonl|json-seq|json-stream|stream\+json|event-stream/i.test(contentType)) return false;
  return bodyText.trim() !== "";
}

/** 行の raw_response_meta.l2.liveOutputExample（2026-10-20・影の記録。l2_schema は変えない）。 */
export type LiveOutputExampleShadow = {
  exampleHash: string | null;
  shadowStatus: string;
  shadowReason: L2Reason | null;
  shadowSource: L2DeclarationSource;
};

/** 見本の sha256（JSON.stringify）。第三者の値なので、落ちたら null。 */
export function liveOutputExampleHash(example: Record<string, unknown>): string | null {
  try {
    const json = JSON.stringify(example);
    return typeof json === "string" ? createHash("sha256").update(json, "utf8").digest("hex") : null;
  } catch {
    return null;
  }
}

type ResolvedOutput = {
  requiredKeys: string[];
  exampleProps: Record<string, unknown> | null;
  source: L2DeclarationSource;
  /** ハッシュする対象。見本、402 の outputSchema、カタログの schema 全体、のどれか。 */
  hashOf: "example" | "live_schema" | "catalog" | "none";
};

/**
 * 使う宣言（2026-11-12）。売り手の今の 402 を先、カタログは予備。
 *   1. challenge の outputSchema から必須キーかプロパティが取れるならそれ（live_402）。
 *   2. 取れないとき、outputSchema の見本か liveOutputExample。カタログも宣言しているなら
 *      見本の最上位キーを必須にする（応答が見本に合っていればカタログの欠けでは mismatch にしない）。
 *      カタログが宣言していなければ必須キーは空（見本のキーが欠けても mismatch にしない）。
 *   3. 402 に宣言が無ければカタログ。
 *   4. どちらも無ければ今までどおり宣言なし。
 */
function resolveOutputDeclaration(
  declaredSchema: unknown,
  liveOutputExample?: Record<string, unknown> | null,
  liveOutputSchema?: unknown,
): ResolvedOutput {
  const fromSchema = declarationFromOutputSchema(liveOutputSchema);
  if (fromSchema.requiredKeys.length > 0 || fromSchema.exampleProps) {
    return { requiredKeys: fromSchema.requiredKeys, exampleProps: fromSchema.exampleProps, source: "live_402", hashOf: "live_schema" };
  }
  const sample = fromSchema.sample ?? usableLiveExample(liveOutputExample);
  const catalog = catalogOutputOf(declaredSchema);
  const catalogDeclares = catalog.requiredKeys.length > 0 || !!catalog.exampleProps;
  if (sample) {
    // 見本そのものが JSON Schema の文書（項目がすべて Schema の語で、type が object）のときだけ Schema として読む。
    // 本物の答えの見本に properties・required という名の項目がある場合（GeoJSON など）を Schema と取り違えない（2026-11-17 第三者点検）。
    const fromSample = looksLikeJsonSchemaDoc(sample) ? readOutputNode(sample) : { requiredKeys: [], exampleProps: null, sample: null };
    if (fromSample.requiredKeys.length > 0 || fromSample.exampleProps) {
      return {
        requiredKeys: catalogDeclares ? fromSample.requiredKeys : [],
        exampleProps: fromSample.exampleProps,
        source: "live_402",
        hashOf: "example",
      };
    }
    // Schema の文書に見えるのに項目が読めないときは、見本の項目名（type・properties など）を必須にしない（宣言なしとして扱う）。
    if (looksLikeJsonSchemaDoc(sample)) {
      return { requiredKeys: [], exampleProps: null, source: "live_402", hashOf: "example" };
    }
    return {
      requiredKeys: catalogDeclares ? Object.keys(sample) : [],
      exampleProps: sample,
      source: "live_402",
      hashOf: "example",
    };
  }
  if (catalogDeclares) {
    return { requiredKeys: catalog.requiredKeys, exampleProps: catalog.exampleProps, source: "catalog", hashOf: "catalog" };
  }
  return { requiredKeys: [], exampleProps: null, source: null, hashOf: "none" };
}

/** 宣言の output から、必須キーと例のプロパティを取り出す。第2引数は見本、第3引数は challenge の outputSchema。 */
export function declaredOutputOf(
  declaredSchema: unknown,
  liveOutputExample?: Record<string, unknown> | null,
  liveOutputSchema?: unknown,
): { requiredKeys: string[]; exampleProps: Record<string, unknown> | null } {
  const r = resolveOutputDeclaration(declaredSchema, liveOutputExample, liveOutputSchema);
  return { requiredKeys: r.requiredKeys, exampleProps: r.exampleProps };
}

/** 購入の行が照合に使った宣言に必須の出力キーが無い（兄弟目録への影の対象）。 */
export function paidRowL2NamedNoRequiredOutputKeys(
  declaredSchema: unknown,
  liveOutputExample?: Record<string, unknown> | null,
  liveOutputSchema?: unknown,
): boolean {
  return declaredOutputOf(declaredSchema, liveOutputExample, liveOutputSchema).requiredKeys.length === 0;
}

/** 判定・台帳が bodyHead を読む SQL 節（購入行の別名）。mismatch と測り直し出品の match/no_declaration だけ。 */
export function purchaseBodyHeadSelectSql(pAlias: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(pAlias)) {
    throw new Error(`purchaseBodyHeadSelectSql: bad alias ${JSON.stringify(pAlias)}`);
  }
  const a = pAlias;
  return `CASE WHEN (
    ${a}.l2_schema = 'mismatch'
    OR (
      ${a}.status = 'settled'
      AND ${a}.l2_schema IN ('match', 'no_declaration')
      AND EXISTS (
        SELECT 1 FROM x402_endpoints ep_bh
        WHERE ep_bh.id = ${a}.endpoint_id
          AND ep_bh.source = 'seller_retest_request'
      )
    )
  ) AND jsonb_typeof(${a}.raw_response_meta) = 'object'
  THEN left(${a}.raw_response_meta->>'bodyHead', ${BODY_HEAD_CHARS}) END`;
}

/** 宣言の出どころ（本文・Content-Type を見ない版。見本を当てられる応答かは checkL2Detailed の declarationSource が見る）。 */
export function l2DeclarationSource(
  declaredSchema: unknown,
  liveOutputExample?: Record<string, unknown> | null,
  liveOutputSchema?: unknown,
): L2DeclarationSource {
  return resolveOutputDeclaration(declaredSchema, liveOutputExample, liveOutputSchema).source;
}

/**
 * 使う宣言が型の宣言（402 の outputSchema・カタログのスキーマ）か、見本の値か（2026-11-15 J1・内部）。
 * 見本の値は型の宣言ではないので、answer-check の declared_type は見本からは fail を出さない。
 */
export function l2DeclarationKindOf(
  declaredSchema: unknown,
  liveOutputExample?: Record<string, unknown> | null,
  liveOutputSchema?: unknown,
): "schema" | "example" | "none" {
  const hashOf = resolveOutputDeclaration(declaredSchema, liveOutputExample, liveOutputSchema).hashOf;
  if (hashOf === "example") return "example";
  if (hashOf === "none") return "none";
  return "schema";
}

/** 本文が JSON の頭（空白の後の { か [）で始まるか。 */
export function looksLikeJson(body: string): boolean {
  const c = body.trimStart().charAt(0);
  return c === "{" || c === "[";
}

function parsedRecord(bodyText: string): { ok: true; rec: Record<string, unknown> | null } | { ok: false } {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    // 配列も従来どおり object として扱う（キーは無いので、必須キーがあれば欠ける）。
    return { ok: true, rec: typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null };
  } catch {
    return { ok: false };
  }
}

/**
 * L2 の判定（純関数）。
 *
 * 宣言が無い、または出力に必須キーも例のプロパティも無ければ no_declaration（失敗にしない。2026-09-29 まで
 * 読めない本文はこの場合も mismatch になっていた——本番の mismatch 711 行のうち 437 行）。
 * 欠けたキー（missing）は JSON として読めた本文からだけ作る。
 *
 * 2026-10-20: 第5引数 liveOutputExample は無払い 402 の見本。カタログが宣言していないとき、
 * 見本のキーが欠けても mismatch にしない。schema が null でも見本があればそれで判定する。
 * 2026-11-12: 第6引数 liveOutputSchema は challenge の outputSchema。402 を先、カタログは予備。
 * 両方が宣言していて応答が 402 側に合っていれば mismatch にしない。declarationHash は使った宣言の sha256。
 * 402 を渡さない呼び出しの status は、カタログだけのとき今までどおり。
 */
export function checkL2Detailed(
  declaredSchema: unknown,
  bodyText: string,
  contentType: string | null,
  bodyIncomplete: L2NotCheckedReason | null = null,
  liveOutputExample?: Record<string, unknown> | null,
  liveOutputSchema?: unknown,
): {
  status: string;
  missing: string[];
  declarationHash: string | null;
  responseHash: string;
  reason: L2Reason | null;
  declarationSource: L2DeclarationSource;
} {
  const schema = typeof declaredSchema === "object" && declaredSchema !== null ? (declaredSchema as Record<string, unknown>) : null;
  const exampleApplies = liveExampleApplies(bodyText, contentType);
  const live = liveOutputExample && exampleApplies ? liveOutputExample : null;
  const liveSchema = outputSchemaForCheck(liveOutputSchema, exampleApplies);
  const resolved = resolveOutputDeclaration(declaredSchema, live, liveSchema);
  const sha = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
  // 見本を使ったときは見本、outputSchema を使ったときはそのオブジェクト、それ以外は schema 全体。
  // 第三者の値なので、stringify が落ちたらハッシュだけ null にする（判定自体は止めない）。
  let declarationHash: string | null = null;
  const hashJson = (value: unknown): string | null => {
    try {
      const json = JSON.stringify(value);
      return typeof json === "string" ? sha(json) : null;
    } catch {
      return null;
    }
  };
  if (resolved.hashOf === "example") declarationHash = hashJson(resolved.exampleProps);
  else if (resolved.hashOf === "live_schema") declarationHash = hashJson(liveSchema);
  else if (schema) declarationHash = hashJson(schema);
  const out = (status: string, reason: L2Reason | null, missing: string[] = []) => ({
    status,
    missing,
    declarationHash,
    responseHash: sha(bodyText),
    reason,
    declarationSource: resolved.source,
  });
  // schema が null でも、402 の宣言があれば下の判定へ進む。無ければ従来の no_declaration。
  if (!schema && resolved.source !== "live_402") return out("no_declaration", null);
  const { requiredKeys, exampleProps } = resolved;
  const missingIn = (rec: Record<string, unknown>) => requiredKeys.filter((k) => !(k in rec));

  // Content-Type だけで決まる判定は本文の長さに依らない。欠けたキーは本文が読めたときだけ並べる。
  if (!contentType?.includes("json")) {
    if (requiredKeys.length === 0) return out("no_declaration", null);
    const p = bodyIncomplete ? ({ ok: false } as const) : parsedRecord(bodyText);
    return out("mismatch", "not_json_content_type", p.ok && p.rec ? missingIn(p.rec) : []);
  }
  if (requiredKeys.length === 0 && !exampleProps) return out("no_declaration", null);
  // 本文を読み切れていなければ判定しない（切れた JSON は閉じないので、読めば必ず読めない）。
  if (bodyIncomplete) return out("not_checked", bodyIncomplete);

  const p = parsedRecord(bodyText);
  // 最後まで読めた本文が JSON として読めないのは売り手の不具合（mismatch）。欠けたキーは作らない。
  if (!p.ok) return looksLikeJson(bodyText) ? out("mismatch", "unparseable") : out("mismatch", "not_json_body");
  if (!p.rec) return out("mismatch", "not_object");
  const missing = missingIn(p.rec);
  return missing.length > 0 ? out("mismatch", "missing_keys", missing) : out("match", null);
}

/**
 * JSON の頭（途中で切れていてよい）から、根のオブジェクトの最上位のキーを拾う。根がオブジェクトでなければ空。
 * 文字列の中の括弧・エスケープは数えない。深さ 1 で「文字列の直後に : が来る」ものだけをキーとする。
 */
export function topLevelKeysOfJsonHead(head: string): Set<string> {
  const keys = new Set<string>();
  const t = head.trimStart();
  if (t.charAt(0) !== "{") return keys;
  let depth = 0;
  let i = 0;
  while (i < t.length) {
    const c = t[i];
    if (c === '"') {
      let j = i + 1;
      let raw = "";
      while (j < t.length && t[j] !== '"') {
        if (t[j] === "\\") {
          raw += t.slice(j, j + 2);
          j += 2;
        } else {
          raw += t[j];
          j += 1;
        }
      }
      if (j >= t.length) break; // 文字列の途中で切れた
      let k = j + 1;
      while (k < t.length && /\s/.test(t[k])) k++;
      if (depth === 1 && t[k] === ":") {
        try {
          keys.add(JSON.parse(`"${raw}"`) as string);
        } catch {
          keys.add(raw);
        }
      }
      i = j + 1;
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    i++;
  }
  return keys;
}

/**
 * 印（raw_response_meta.l2.reason）の無い古い行の L2 を読み直す（2026-09-29 より前の行・純関数）。
 *
 * 古い行は 16,000 バイトで切った本文を判定し、読めない本文でも mismatch・欠けたキー＝宣言した必須キー全部と
 * 記録していた。本文は残っていない（先頭 500 文字の bodyHead だけ）ので、次の順で読み直す:
 *   - mismatch 以外・印のある行・Content-Type が JSON でない行 → そのまま（Content-Type の判定は本文に依らない）
 *   - 今の掲載に出力の宣言が無い（必須キーも例のプロパティも無い）→ no_declaration（今の規則 checkL2Detailed と同じ・
 *     本文の形を問わない）。2026-11-02.2 まで長い本文は mismatch と読んでいた。窓の外の配達を読むようにしたら 185 件が
 *     undeclared から l2_mismatch_unexplained に変わり、allow_without_l1 の呼び手で 148 件が ALLOW を失った。元の本文の
 *     長さの記録が無く、16,000 バイトで切れたのか壊れていたのかを区別できない。証拠が無いので売り手に不一致を付けない。
 *   - bodyHead が本文の全部（500 文字未満）→ 今の規則で判定し直す（閉じていない JSON は mismatch・欠けたキーは空）
 *   - それより長い本文で、欠けたキーの記録が無い: JSON の頭で始まるか頭が無ければ、同じ理由で区別できないので
 *     not_checked（legacy_no_evidence）。JSON の頭ですらない本文は切れても JSON にならないので mismatch のまま。
 *   - それより長い本文で、記録した欠けたキーのどれかが bodyHead の最上位に見える → 切れた証拠（キーはあるのに
 *     読めなかった）なので not_checked（legacy_body_cut）。それ以外はそのまま mismatch（例: 必須キーが output の
 *     下にある本物の不一致・api.agentsouk.dev）。
 */
export function legacyL2SchemaOf(input: {
  l2Schema: string | null;
  l2Reason: string | null | undefined;
  missing: readonly string[] | null | undefined;
  bodyHead: string | null | undefined;
  contentType: string | null | undefined;
  declaredSchema: unknown;
}): { l2Schema: string | null; missing: string[] | null; reason: L2Reason | null } {
  const keep = { l2Schema: input.l2Schema, missing: input.missing ? [...input.missing] : null, reason: (input.l2Reason ?? null) as L2Reason | null };
  if (input.l2Schema !== "mismatch" || input.l2Reason) return keep;
  if (!input.contentType?.includes("json")) return keep;
  const { requiredKeys, exampleProps } = declaredOutputOf(input.declaredSchema);
  if (requiredKeys.length === 0 && !exampleProps) return { l2Schema: "no_declaration", missing: null, reason: null };
  const head = input.bodyHead ?? "";
  if (head !== "" && head.length < BODY_HEAD_CHARS) {
    const d = checkL2Detailed(input.declaredSchema, head, input.contentType);
    return { l2Schema: d.status, missing: d.status === "mismatch" ? d.missing : null, reason: d.reason };
  }
  const missing = input.missing ?? [];
  if (missing.length === 0) {
    return head === "" || looksLikeJson(head) ? { l2Schema: "not_checked", missing: null, reason: "legacy_no_evidence" } : keep;
  }
  const top = topLevelKeysOfJsonHead(head);
  if (missing.some((k) => top.has(k))) return { l2Schema: "not_checked", missing: null, reason: "legacy_body_cut" };
  return keep;
}

/**
 * 2026-09-29 監査 7 周目: 1 行の L2 の「読み直した値」（記録頁・export.csv の l2_reading・判定の facts.l2 が同じ関数を通す）。
 * 台帳の l2_schema は変えない（互換）。読み直しの材料は raw_response_meta の l2（reason・missing）・bodyHead（mismatch の行だけ）・
 * contentType と、出品の今の宣言。SQL は l2ReadingColumnsSql が同じ材料を取り出す。
 */
export type L2ReadingContext = {
  answerCheck?: unknown;
};

export function binaryKindExactPassOf(answerCheck: unknown): boolean {
  if (!answerCheck || typeof answerCheck !== "object" || Array.isArray(answerCheck)) return false;
  const verdicts = (answerCheck as Record<string, unknown>).verdicts;
  if (!Array.isArray(verdicts)) return false;
  for (const raw of verdicts) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const v = raw as Record<string, unknown>;
    if (v.check !== "binary_kind" || v.result !== "pass") continue;
    const detail = v.detail;
    if (detail && typeof detail === "object" && !Array.isArray(detail) && (detail as Record<string, unknown>).exact === true) {
      return true;
    }
  }
  return false;
}

/** 購入の時に、宣言した種類と本文の先頭だけで match と記録した行か。 */
export function storedBinaryMatch(l2Detail: unknown): boolean {
  return Boolean(l2Detail && typeof l2Detail === "object" && (l2Detail as Record<string, unknown>).binary);
}

/**
 * 宣言（402 か目録）と届いた本文の型の突き合わせは、購入の後の検査（answer-check/binary-kind.ts）が済ませて
 * 購入の行に残している。pass は宣言が読めた時にしか付かないので、ここで非公開の 402 の原本を読み直さない。
 */
export function binaryNoDeclarationReadsAsMatch(
  row: { l2Schema: string | null },
  ctx: L2ReadingContext,
  catalogDeclaredSchema: unknown,
): boolean {
  if (row.l2Schema !== "no_declaration") return false;
  if (catalogDeclaresOutput(catalogDeclaredSchema)) return false;
  return binaryKindExactPassOf(ctx.answerCheck);
}

export function l2ReadingOf(
  row: { l2Schema: string | null; l2Detail?: unknown; bodyHead?: string | null; contentType?: string | null },
  declaredSchema: unknown,
  ctx?: L2ReadingContext,
): string | null {
  // 種類だけを見た合格は、今の目録が JSON の出力を宣言している掲載では、その宣言を確かめたことにならない。
  if (row.l2Schema === "match" && storedBinaryMatch(row.l2Detail) && catalogDeclaresOutput(declaredSchema)) return "not_checked";
  const d = row.l2Detail && typeof row.l2Detail === "object" ? (row.l2Detail as Record<string, unknown>) : null;
  const missing = d && Array.isArray(d.missing) ? d.missing.filter((k): k is string => typeof k === "string") : null;
  const legacy = legacyL2SchemaOf({
    l2Schema: row.l2Schema,
    l2Reason: d && typeof d.reason === "string" ? d.reason : null,
    missing,
    bodyHead: row.bodyHead ?? null,
    contentType: row.contentType ?? null,
    declaredSchema,
  }).l2Schema;
  if (legacy === "match" || legacy === "mismatch") return legacy;
  if (binaryNoDeclarationReadsAsMatch(row, ctx ?? {}, declaredSchema)) return "match";
  return legacy;
}

export function l2IsUnexplainedMismatchRow(row: {
  l2Schema: string | null;
  l2Detail?: { missing?: string[]; reason?: string | null } | null;
}): boolean {
  if (row.l2Schema !== "mismatch") return false;
  const missing = row.l2Detail?.missing ?? [];
  if (missing.length > 0) return false;
  if (row.l2Detail?.reason === "missing_keys") return false;
  return true;
}

/** l2ReadingOf の材料を取り出す SQL の列（alias は購入行の表の別名）。本文の先頭は mismatch の行だけ読む。 */
export function l2ReadingColumnsSql(alias: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error(`l2ReadingColumnsSql: bad alias ${JSON.stringify(alias)}`);
  const m = `${alias}.raw_response_meta`;
  return [
    `CASE WHEN jsonb_typeof(${m}) = 'object' THEN ${m}->'l2' END AS l2_detail`,
    `${purchaseBodyHeadSelectSql(alias)} AS l2_body_head`,
    `CASE WHEN jsonb_typeof(${m}) = 'object' THEN left(${m}->>'contentType', 60) END AS l2_content_type`,
  ].join(", ");
}

// ============================================================
// バイナリ出力の宣言と本文（2026-11-15 J1）。2026-12-24.3 から L1 の購入記録と判定で使う。
// ============================================================

export type BinaryKind = "png" | "jpeg" | "gif" | "webp" | "pdf";

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_PREFIX = new Uint8Array([0xff, 0xd8, 0xff]);
const PDF_PREFIX = "%PDF-";

function bytesEqual(a: Uint8Array, b: Uint8Array, len?: number): boolean {
  const n = len ?? Math.min(a.length, b.length);
  if (a.length < n || b.length < n) return false;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

function bytesStartsWithText(bytes: Uint8Array, text: string): boolean {
  const enc = new TextEncoder().encode(text);
  return bytesEqual(bytes, enc, enc.length);
}

/** 生のバイトから画像・PDF の種類を厳密に判定する。 */
export function binaryKindOfBytes(bytes: Uint8Array): BinaryKind | null {
  if (bytes.length >= 8 && bytesEqual(bytes, PNG_MAGIC, 8)) return "png";
  if (bytes.length >= 3 && bytesEqual(bytes, JPEG_PREFIX, 3)) return "jpeg";
  if (bytes.length >= 6) {
    const head = new TextDecoder().decode(bytes.slice(0, 6));
    if (head === "GIF87a" || head === "GIF89a") return "gif";
  }
  if (bytes.length >= 12 && bytesStartsWithText(bytes, "RIFF")) {
    const tag = new TextDecoder().decode(bytes.slice(8, 12));
    if (tag === "WEBP") return "webp";
  }
  if (bytesStartsWithText(bytes, PDF_PREFIX)) return "pdf";
  return null;
}

const PNG_TEXT_PREFIX = "\uFFFDPNG\r\n\u001a\n";

/** UTF-8 に直した文字列から種類を判定する（U+0000 削除後もよい）。 */
export function binaryKindOfDecodedText(text: string): { kind: BinaryKind; exact: boolean } | null {
  if (text.startsWith(PNG_TEXT_PREFIX)) return { kind: "png", exact: true };
  if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) return { kind: "gif", exact: true };
  if (text.startsWith(PDF_PREFIX)) return { kind: "pdf", exact: true };
  if (/^RIFF[\s\S]{0,4}WEBP/.test(text)) return { kind: "webp", exact: true };
  const fffd = text.match(/^(\uFFFD+)/);
  if (fffd && fffd[1]!.length >= 3) {
    const rest = text.slice(fffd[1].length).trimStart();
    if (rest.startsWith("<") || rest.startsWith("{") || rest.startsWith("[")) return null;
    return { kind: "jpeg", exact: false };
  }
  return null;
}

function normalizeBinaryMediaType(raw: string): string | null {
  try {
    const base = raw.trim().toLowerCase().split(";")[0]!.trim();
    if (base === "image/jpg" || base === "image/pjpeg") return "image/jpeg";
    if (
      base === "image/png" ||
      base === "image/jpeg" ||
      base === "image/gif" ||
      base === "image/webp" ||
      base === "application/pdf" ||
      base === "application/octet-stream" ||
      base === "image/*"
    ) {
      return base;
    }
    return null;
  } catch {
    return null;
  }
}

function contentMediaTypeFromSchemaNode(node: unknown): string | null {
  const root = asPlain(node);
  if (!root) return null;
  if (typeof root.contentMediaType === "string") {
    const n = normalizeBinaryMediaType(root.contentMediaType);
    if (n) return n;
  }
  const output = asPlain(root.output);
  if (output) {
    if (typeof output.contentMediaType === "string") {
      const n = normalizeBinaryMediaType(output.contentMediaType);
      if (n) return n;
    }
    const ex = asPlain(output.example);
    if (ex && typeof ex.contentMediaType === "string") {
      const n = normalizeBinaryMediaType(ex.contentMediaType);
      if (n) return n;
    }
  }
  const example = asPlain(root.example);
  if (example && typeof example.contentMediaType === "string") {
    const n = normalizeBinaryMediaType(example.contentMediaType);
    if (n) return n;
  }
  return null;
}

/** 402 文書からバイナリ出力の contentMediaType を取る。 */
export function binaryMediaTypeFromDocument(document: unknown): string | null {
  try {
    const root = asPlain(document);
    if (!root) return null;
    if (Array.isArray(root.accepts)) {
      for (const accept of root.accepts) {
        const rec = asPlain(accept);
        if (!rec || rec.outputSchema == null) continue;
        const mt = contentMediaTypeFromSchemaNode(rec.outputSchema);
        if (mt) return mt;
      }
    }
    const bazaar = asPlain(root.extensions)?.bazaar;
    const schema = asPlain(asPlain(bazaar)?.schema);
    const props = asPlain(schema?.properties);
    const output = asPlain(props?.output);
    const outputProps = asPlain(output?.properties);
    const example = asPlain(outputProps?.example);
    if (example && typeof example.contentMediaType === "string") {
      return normalizeBinaryMediaType(example.contentMediaType);
    }
    return null;
  } catch {
    return null;
  }
}

/** カタログの v1 schema からバイナリ出力の contentMediaType を取る。 */
export function binaryMediaTypeFromCatalog(declaredSchema: unknown): string | null {
  try {
    const schema = asPlain(declaredSchema);
    const props = asPlain(schema?.properties);
    const output = asPlain(props?.output);
    const outputProps = asPlain(output?.properties);
    const example = asPlain(outputProps?.example);
    if (example && typeof example.contentMediaType === "string") {
      return normalizeBinaryMediaType(example.contentMediaType);
    }
    return null;
  } catch {
    return null;
  }
}

function bodyIsWhitespaceOnly(body: string | Uint8Array): boolean {
  if (body instanceof Uint8Array) {
    if (body.length === 0) return true;
    for (const b of body) {
      if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) return false;
    }
    return true;
  }
  return body.trim() === "";
}

/** 無払いの 402 からバイナリの contentMediaType を取る（liveOutputSchemaOf と同じ順）。 */
export function liveBinaryMediaTypeOf(input: {
  bodyText?: unknown;
  headers?: { get(name: string): string | null } | null;
}): string | null {
  try {
    const headerB64 = paymentRequiredHeader(input.headers);
    if (headerB64 !== null) {
      const headerDoc = jsonFromBase64(headerB64);
      if (headerDoc.ok) {
        const fromHeader = binaryMediaTypeFromDocument(headerDoc.value);
        if (fromHeader) return fromHeader;
      }
    }
    if (typeof input.bodyText === "string" && input.bodyText !== "") {
      const bodyDoc = jsonFromText(input.bodyText);
      if (bodyDoc !== undefined) return binaryMediaTypeFromDocument(bodyDoc);
    }
    return null;
  } catch {
    return null;
  }
}

export type L2BinaryReason =
  | "binary_empty"
  | "binary_kind_mismatch"
  | "binary_kind_unknown"
  | "binary_text_body"
  | "binary_kind_inexact";

function detectBinaryKind(body: string | Uint8Array): { kind: BinaryKind; exact: boolean } | null {
  if (body instanceof Uint8Array) {
    const kind = binaryKindOfBytes(body);
    return kind ? { kind, exact: true } : null;
  }
  return binaryKindOfDecodedText(body);
}

function imageWildcardMatches(kind: BinaryKind): boolean {
  return kind === "png" || kind === "jpeg" || kind === "gif" || kind === "webp";
}

function contentTypeAgreesWithDeclared(contentType: string | null, declared: string): boolean | null {
  if (contentType === null || contentType === undefined) return null;
  const norm = normalizeBinaryMediaType(contentType);
  if (!norm) return false;
  if (declared === "image/*") return norm.startsWith("image/");
  if (declared === "application/octet-stream") return true;
  return norm === declared;
}

/** バイナリ宣言と本文の一致（純関数）。 */
export function checkL2Binary(input: {
  mediaType: string;
  body: string | Uint8Array;
  contentType: string | null;
  bodyIncomplete?: L2NotCheckedReason | null;
}): {
  status: "match" | "mismatch" | "not_checked";
  reason: L2BinaryReason | L2NotCheckedReason | null;
  declaredMediaType: string;
  detectedKind: BinaryKind | null;
  exact: boolean;
  contentTypeAgrees: boolean | null;
} {
  const declared = normalizeBinaryMediaType(input.mediaType) ?? input.mediaType.toLowerCase().split(";")[0]!.trim();
  const agrees = contentTypeAgreesWithDeclared(input.contentType, declared);
  const base = {
    declaredMediaType: declared,
    detectedKind: null as BinaryKind | null,
    exact: true,
    contentTypeAgrees: agrees,
  };
  if (input.bodyIncomplete === "body_timeout" || input.bodyIncomplete === "body_read_error") {
    return { ...base, status: "not_checked", reason: input.bodyIncomplete };
  }
  const empty = bodyIsWhitespaceOnly(input.body);
  if (empty) {
    return { ...base, status: "not_checked", reason: "binary_empty" };
  }
  const bodyStr = input.body instanceof Uint8Array ? new TextDecoder().decode(input.body) : input.body;
  const detected = detectBinaryKind(input.body);
  if (detected) {
    const { kind, exact } = detected;
    const withKind = { ...base, detectedKind: kind, exact };
    const kindMatches = (d: string, k: BinaryKind): boolean => {
      if (d === "image/*") return imageWildcardMatches(k);
      if (d === "application/octet-stream") return true;
      if (d === "image/png") return k === "png";
      if (d === "image/jpeg") return k === "jpeg";
      if (d === "image/gif") return k === "gif";
      if (d === "image/webp") return k === "webp";
      if (d === "application/pdf") return k === "pdf";
      return false;
    };
    if (!exact) {
      return { ...withKind, status: "not_checked", reason: "binary_kind_inexact" };
    }
    if (kindMatches(declared, kind)) {
      return { ...withKind, status: "match", reason: null };
    }
    // mismatch は特定の型の宣言（image/png 等）と exact な別の型のときだけ。image/* は特定の型ではないので not_checked。
    if (declared === "image/*") {
      return { ...withKind, status: "not_checked", reason: "binary_kind_unknown" };
    }
    return { ...withKind, status: "mismatch", reason: "binary_kind_mismatch" };
  }
  const afterLeadingFffd = (() => {
    const m = bodyStr.match(/^(\uFFFD+)/);
    if (m && m[1]!.length >= 3) return bodyStr.slice(m[1].length).trimStart();
    return null;
  })();
  const textBodyTail =
    looksLikeJson(bodyStr) ||
    bodyStr.trimStart().startsWith("<") ||
    (afterLeadingFffd !== null &&
      (afterLeadingFffd.startsWith("<") || afterLeadingFffd.startsWith("{") || afterLeadingFffd.startsWith("[")));
  if (textBodyTail) {
    return { ...base, status: "not_checked", reason: "binary_text_body", exact: false };
  }
  return { ...base, status: "not_checked", reason: "binary_kind_unknown", exact: false };
}

function binaryMediaTypeIsSupported(mt: string | null): mt is string {
  return mt !== null && normalizeBinaryMediaType(mt) !== null;
}

/**
 * JSON 宣言が無いときだけバイナリ宣言で L2 を差し替える（L1 の購入記録で使う）。
 */
export type CheckL2WithBinaryDeclarationResult = Omit<ReturnType<typeof checkL2Detailed>, "reason"> & {
  reason: L2Reason | L2BinaryReason | L2NotCheckedReason | null;
  binary?: {
    declaredMediaType: string;
    detectedKind: BinaryKind | null;
    exact: boolean;
    contentTypeAgrees: boolean | null;
  };
};

export function checkL2WithBinaryDeclaration(
  declaredSchema: unknown,
  bodyText: string,
  contentType: string | null,
  bodyIncomplete: L2NotCheckedReason | null = null,
  liveOutputExample?: Record<string, unknown> | null,
  liveOutputSchema?: unknown,
  binaryMediaType: string | null = null,
  binarySource: "live_402" | "catalog" = "live_402",
): CheckL2WithBinaryDeclarationResult {
  const detailed = checkL2Detailed(
    declaredSchema,
    bodyText,
    contentType,
    bodyIncomplete,
    liveOutputExample,
    liveOutputSchema,
  );
  if (detailed.status !== "no_declaration" || !binaryMediaTypeIsSupported(binaryMediaType)) {
    return detailed;
  }
  const body: string | Uint8Array = bodyText;
  const bin = checkL2Binary({
    mediaType: binaryMediaType!,
    body,
    contentType,
    bodyIncomplete,
  });
  const sha = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");
  const normMt = normalizeBinaryMediaType(binaryMediaType!) ?? binaryMediaType!;
  let declarationHash: string | null = null;
  try {
    const json = JSON.stringify({ contentMediaType: normMt });
    if (typeof json === "string") declarationHash = sha(json);
  } catch {
    declarationHash = null;
  }
  return {
    status: bin.status,
    missing: [],
    declarationHash,
    responseHash: detailed.responseHash,
    reason: bin.reason,
    declarationSource: binarySource,
    binary: {
      declaredMediaType: bin.declaredMediaType,
      detectedKind: bin.detectedKind,
      exact: bin.exact,
      contentTypeAgrees: bin.contentTypeAgrees,
    },
  };
}
