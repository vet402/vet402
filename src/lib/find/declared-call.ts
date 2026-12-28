// ============================================================
// 売り手の宣言から、要求の作り方を組み立てる（2026-12-28）。find の call_with と、check の call_with が同じ関数を使う。
// 入口: declaredCallOf。DB も外も読まない。
//
// 材料は 2 つだけ:
//   declaredSchema  x402_endpoints.declared_schema（売り手の bazaar.schema）。必須の名前・型・説明・見本の値。
//   declaredInput   x402_endpoints.declared_input の queryParams。購入の回が送る規則（declared-input-rules.ts）を
//                   通った見本だけが、毎日の取り込みで入る。ここでも同じ規則をもう一度通す。
// 購入の行の challenge_402（内部専用）は読まない。本文の見本の値はそこにしか無いので、POST は必須の一覧だけになることが多い。
//
// 守ること:
//   - 値を作らない。const・example・examples・default と、保存済みの見本だけ。enum は選択肢として見せ、値には選ばない。
//   - 名前・説明・値は売り手の文字。名前は字の種類で、説明は seller-text.ts で、値は safeExample で絞る。
//   - 必須が全部そろわない見本は query / body に入れない（半分の要求で払わせない）。
//   - どんな宣言でも投げない。深さと数に上限がある。
// ============================================================
import { declaredRequestUrlFromDoc, foldQueryName, isTypePlaceholder } from "@/lib/observatory/declared-input-rules";
import { declaredInputProperty } from "@/lib/observatory/request-body";
import { hasInstructionText, sellerNote } from "@/lib/find/seller-text";
import { redactSecretsForLog } from "@/lib/util/log-safe";

export const MAX_REQUIRED_INPUTS = 12;
export const MAX_OPTIONAL_NAMES = 8;
export const MAX_UNMARKED = 6;
export const MAX_CHOICES = 8;
export const MAX_EXAMPLE_BYTES = 600;
const MAX_VALUE_CHARS = 200;
const MAX_DEPTH = 4;
const MAX_NAMES = 64;
/** 1 つの宣言で見る項目の数の上限（入れ子を掛け合わせた大きな宣言で遅くならないため）。 */
const MAX_NODES = 256;

export type DeclaredCallSource = { declaredSchema: unknown; declaredInput: unknown };

export type InputPlace = "query" | "body" | "path" | "header";

export type RequiredInput = {
  in: InputPlace;
  /** 入れ子は messages[].role の形。 */
  name: string;
  type: string;
  /** 売り手の説明（短く切り、指示とリンクを伏せた）。 */
  note?: string;
  one_of?: (string | number | boolean)[];
  /** query / body を埋められなかったときだけ、この項目の宣言の見本。 */
  example?: unknown;
  /** 鍵や個人の情報に見える見本を出さなかった。 */
  example_withheld?: true;
};

export type DeclaredCall = {
  ready: boolean;
  query: Record<string, string | number | boolean> | null;
  body: unknown;
  content_type: string | null;
  required: RequiredInput[];
  /** 上限で切った時だけ、必須の全部の数。 */
  required_total?: number;
  optional: string[];
  /** 項目を並べて、どれも必須と書かず、見本も無い宣言だけ。名前だけでは作れないので、型と説明を付ける。 */
  unmarked?: RequiredInput[];
  reason: string | null;
};

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : null;
}

const own = (o: Rec | null, k: string): unknown => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

const NAME_RE = /^[A-Za-z_$@][A-Za-z0-9_$@.:[\]-]{0,63}$/;

/** 売り手の項目名として見せてよいか。字の種類と長さ、指示めいた並びを見る。 */
function safeName(name: unknown): name is string {
  return (
    typeof name === "string" && NAME_RE.test(name) && name !== "__proto__" && !hasInstructionText(name.replace(/[_.:-]+/g, " "))
  );
}

function names(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.slice(0, MAX_NAMES).filter((x): x is string => typeof x === "string"))] : [];
}

const SECRET_NAME =
  /(api[_-]?key|secret|passw|passphrase|private[_-]?key|access[_-]?token|refresh[_-]?token|^auth$|authorization|bearer|credential|session|cookie|mnemonic|seed[_-]?phrase|jwt|ssn|passport[_-]?(?:no|num|number|id)|signature)/i;
const PHONE_NAME = /(phone|mobile|msisdn|whatsapp|^tel$)/i;
const KEY_SHAPE = /\b(?:ghp|gho|xox[a-z]|sk|rk|pk|whsec|glpat|github_pat)[_-][A-Za-z0-9_-]{12,}|-----BEGIN /;
const EMAIL = /[^\s@"'<>]+@([^\s@"'<>]+\.[^\s@"'<>]+)/;
const EXAMPLE_MAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const URL_NAME = /(url|uri|link|href|domain|website|site|host|endpoint|image|img|photo|audio|video|file|media|source|src|page|resource|feed|repo)/i;

/** 見本の文字列を出してよいか。鍵・個人の情報・指示・制御文字・長すぎる物・場違いなリンクは出さない。 */
function safeString(name: string, v: string): boolean {
  if (Array.from(v).length > MAX_VALUE_CHARS) return false;
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(v)) return false;
  // ログ用の伏せ字は URL を丸ごと伏せるので、:// を外してから鍵の形だけを見る（URL そのものは下で項目名と照らす）。
  const plain = v.replace(/:\/\//g, " ");
  if (hasInstructionText(v) || KEY_SHAPE.test(v) || redactSecretsForLog(plain) !== plain) return false;
  const mail = EMAIL.exec(v);
  if (mail && !EXAMPLE_MAIL_DOMAIN.test(mail[1]!)) return false;
  if (PHONE_NAME.test(name) && (v.match(/\d/g)?.length ?? 0) >= 8) return false;
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
    if (!URL_NAME.test(name) || !URL.canParse(v)) return false;
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol) || u.username !== "" || u.password !== "") return false;
  }
  return true;
}

/** 値の全部の葉が safeString を通り、項目名が鍵の名でなく、全体が上限に収まるか。 */
function safeExample(name: string, value: unknown, depth = 0): boolean {
  if (SECRET_NAME.test(name) || depth > MAX_DEPTH) return false;
  if (typeof value === "string") return safeString(name, value);
  if (typeof value === "number") return Number.isFinite(value) && !(PHONE_NAME.test(name) && Math.abs(value) >= 1e7);
  if (typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.length <= MAX_NAMES && value.every((x) => safeExample(name, x, depth + 1));
  const r = rec(value);
  if (!r) return false;
  const keys = Object.keys(r);
  return keys.length <= MAX_NAMES && keys.every((k) => safeName(k) && safeExample(k, r[k], depth + 1));
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? "", "utf8");

function isUsableValue(v: unknown): boolean {
  if (v === undefined || v === null || isTypePlaceholder(v)) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0 && v.every(isUsableValue);
  const r = rec(v);
  if (r) return Object.keys(r).length > 0 && Object.values(r).every((x) => x === null || isUsableValue(x));
  return true;
}

/** 宣言に書いてある値。const・example・examples の1つ目・default の順。enum からは選ばない。 */
function declaredValue(field: Rec | null): unknown {
  const examples = own(field, "examples");
  for (const v of [own(field, "const"), own(field, "example"), Array.isArray(examples) ? examples[0] : undefined, own(field, "default")]) {
    if (isUsableValue(v)) return v;
  }
  return undefined;
}

const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);

function typeOf(field: Rec | null, depth = 0): string {
  const t = own(field, "type");
  const list = (Array.isArray(t) ? t.slice(0, 7) : [t]).filter((x): x is string => typeof x === "string" && TYPES.has(x) && x !== "null");
  if (list.length > 0) {
    if (list.length === 1 && list[0] === "array") {
      const item = depth < 1 ? typeOf(rec(own(field, "items")), depth + 1) : "any";
      return item === "any" ? "array" : `array of ${item}`;
    }
    return [...new Set(list)].join(" or ");
  }
  for (const k of ["anyOf", "oneOf"]) {
    const alts = own(field, k);
    if (depth < 1 && Array.isArray(alts)) {
      const each = [...new Set(alts.slice(0, 8).map((a) => typeOf(rec(a), depth + 1)))].filter((x) => x !== "any");
      if (each.length > 0) return each.join(" or ");
    }
  }
  if (rec(own(field, "properties"))) return "object";
  return "any";
}

function choicesOf(name: string, field: Rec | null): (string | number | boolean)[] | null {
  const raw = own(field, "enum");
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const ok = raw
    .slice(0, MAX_CHOICES)
    .filter((v): v is string | number | boolean => ["string", "number", "boolean"].includes(typeof v) && safeExample(name, v) && String(v).length <= 40);
  return ok.length > 0 ? ok : null;
}

function describe(place: InputPlace, prefix: string, name: string, field: Rec | null): RequiredInput {
  const item: RequiredInput = { in: place, name: `${prefix}${name}`, type: typeOf(field) };
  const note = sellerNote(own(field, "description"));
  if (note) item.note = note;
  const choices = choicesOf(name, field);
  if (choices) item.one_of = choices;
  return item;
}

type Walk = { inputs: RequiredInput[]; total: number; unsafe: boolean };

/** 必須の項目を平らにする。必須の object と、object の配列は、その中の必須も並べる。 */
function walkRequired(schema: Rec | null, place: InputPlace, prefix: string, depth: number, out: Walk, skip: (name: string) => boolean): void {
  const props = rec(own(schema, "properties"));
  for (const name of names(own(schema, "required"))) {
    if (out.total >= MAX_NODES) return;
    if (depth === 0 && skip(name)) continue;
    if (!safeName(name)) {
      out.unsafe = true;
      continue;
    }
    out.total++;
    const field = rec(own(props, name));
    if (out.inputs.length < MAX_REQUIRED_INPUTS) out.inputs.push(describe(place, prefix, name, field));
    if (depth + 1 < MAX_DEPTH) {
      if (rec(own(field, "properties"))) walkRequired(field, place, `${prefix}${name}.`, depth + 1, out, skip);
      const items = rec(own(field, "items"));
      if (rec(own(items, "properties"))) walkRequired(items, place, `${prefix}${name}[].`, depth + 1, out, skip);
    }
  }
}

/** 必須が全部、宣言の値で埋まる時だけ、その値。object は中の必須から組む。配列は宣言に値がある時だけ。 */
function assemble(field: Rec | null, depth: number, left: { nodes: number }): unknown {
  if (left.nodes-- <= 0) return undefined;
  const v = declaredValue(field);
  if (v !== undefined) return v;
  const props = rec(own(field, "properties"));
  const required = names(own(field, "required"));
  if (!props || required.length === 0 || depth >= MAX_DEPTH) return undefined;
  const out: Rec = {};
  for (const name of required) {
    if (!safeName(name)) return undefined;
    const inner = assemble(rec(own(props, name)), depth + 1, left);
    if (inner === undefined) return undefined;
    out[name] = inner;
  }
  return out;
}

/** 宣言全体の見本（example など）が、必須の名前を全部持っているか。 */
function holdsRequired(field: Rec | null, value: unknown): boolean {
  const required = names(own(field, "required"));
  if (required.length === 0) return true;
  const r = rec(value);
  return r !== null && required.every((n) => own(r, n) !== undefined && own(r, n) !== null);
}

const PATH_BLANK = /^(?::([A-Za-z_]\w*)|\{([^{}]+)\}|\[([^[\]]+)\]|<([^<>]+)>)$/;

/** URL の道に残っている、値を入れる場所（:id・{id}・[id]）。埋まった例ではない。 */
export function pathBlanks(url: string): string[] {
  if (!URL.canParse(url)) return [];
  return new URL(url).pathname.split("/").flatMap((seg) => {
    let s = seg;
    try {
      s = decodeURIComponent(seg);
    } catch {
      // 壊れた % 符号は、そのままの字で読む。
    }
    const m = PATH_BLANK.exec(s);
    return m ? [(m[1] ?? m[2] ?? m[3] ?? m[4])!] : [];
  });
}

const IGNORED_HEADERS = new Set(["content-type", "accept", "user-agent", "content-length", "host", "x-payment", "payment-signature"]);
const CONTENT_TYPES: Record<string, string> = { json: "application/json", "form-data": "multipart/form-data", text: "text/plain" };

function contentTypeOf(schema: unknown, body: Rec | null, sendsBody: boolean): string | null {
  if (!sendsBody || !body) return null;
  const field = rec(declaredInputProperty(schema, "bodyType"));
  const choices = own(field, "enum");
  const said = own(field, "const") ?? (Array.isArray(choices) && choices.length === 1 ? choices[0] : undefined);
  if (typeof said === "string") return Object.prototype.hasOwnProperty.call(CONTENT_TYPES, said) ? CONTENT_TYPES[said]! : null;
  return "application/json";
}

function listOf(items: readonly RequiredInput[]): string {
  const shown = items.slice(0, 5).map((i) => i.name);
  return shown.join(", ") + (items.length > shown.length ? `, and ${items.length - shown.length} more` : "");
}

function build(input: { url: string; method: string | null; declared: DeclaredCallSource }): DeclaredCall | null {
  const { url, method } = input;
  const schema = input.declared.declaredSchema;
  const inputSchema = rec(own(rec(own(rec(schema), "properties")), "input"));
  const sendsBody = method !== null && method !== "GET" && method !== "HEAD";
  const querySchema = rec(declaredInputProperty(schema, "queryParams"));
  const bodySchema = rec(declaredInputProperty(schema, "body"));
  const headerSchema = rec(declaredInputProperty(schema, "headers"));

  // 保存済みの見本を、購入の回と同じ規則で読む。URL に既にある名前はここで外れる。
  const stored = declaredRequestUrlFromDoc({
    resourceUrl: url,
    document: { extensions: { bazaar: { info: { input: { queryParams: own(rec(input.declared.declaredInput), "queryParams") } } } } },
  });
  const sample = stored.source === "declared" && stored.query ? [...new URLSearchParams(stored.query)] : [];
  if (!rec(own(inputSchema, "properties")) && sample.length === 0) return null;

  const listed = new Set(URL.canParse(url) ? [...new URL(url).searchParams.keys()].map(foldQueryName) : []);
  const inUrl = (name: string) => listed.has(foldQueryName(name));
  const never = () => false;

  const q: Walk = { inputs: [], total: 0, unsafe: false };
  walkRequired(querySchema, "query", "", 0, q, inUrl);
  const b: Walk = { inputs: [], total: 0, unsafe: false };
  if (sendsBody) walkRequired(bodySchema, "body", "", 0, b, never);
  const h: Walk = { inputs: [], total: 0, unsafe: false };
  walkRequired(headerSchema, "header", "", 0, h, (name) => IGNORED_HEADERS.has(name.toLowerCase()));
  const pathSchema = rec(declaredInputProperty(schema, "pathParams"));
  const blanks = pathBlanks(url);
  const p: RequiredInput[] = blanks.filter(safeName).map((name) => {
    const field = rec(own(rec(own(pathSchema, "properties")), name));
    const note = sellerNote(own(field, "description"));
    return { in: "path", name, type: field ? typeOf(field) : "string", ...(note ? { note } : {}) };
  });

  // クエリ: 保存済みの見本に、宣言の値で足りない必須を足す。1つでも欠けるか出せない値があれば、まとめて使わない。
  const queryProps = rec(own(querySchema, "properties"));
  const query = new Map<string, string | number | boolean>(sample);
  for (const name of names(own(querySchema, "required"))) {
    if (inUrl(name) || query.has(name)) continue;
    const v = declaredValue(rec(own(queryProps, name)));
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") query.set(name, v);
  }
  const queryMissing = names(own(querySchema, "required")).some((n) => !inUrl(n) && !query.has(n));
  const queryWithheld = bytes([...query]) > MAX_EXAMPLE_BYTES || [...query].some(([k, v]) => !safeName(k) || !safeExample(k, v));
  const queryOk = !queryMissing && !queryWithheld;

  // 本文: 宣言全体の見本か、必須の項目の値がそろった物。
  const whole = declaredValue(bodySchema);
  const built =
    whole !== undefined && holdsRequired(bodySchema, whole)
      ? whole
      : assemble(bodySchema && { properties: own(bodySchema, "properties"), required: own(bodySchema, "required") }, 0, { nodes: MAX_NODES });
  const bodyWithheld = built !== undefined && (bytes(built) > MAX_EXAMPLE_BYTES || !safeExample("body", built));
  const body = sendsBody && built !== undefined && !bodyWithheld ? built : null;

  // query / body に入らなかった必須には、項目ごとに見本か「出さなかった」印を付ける。
  const annotate = (items: RequiredInput[], props: Rec | null, sampleOf: (name: string) => unknown) => {
    for (const item of items) {
      const field = rec(own(props, item.name));
      const v = sampleOf(item.name) ?? declaredValue(field);
      if (v === undefined || v === null) continue;
      if (bytes(v) <= MAX_VALUE_CHARS && safeExample(item.name, v)) item.example = v;
      else item.example_withheld = true;
    }
  };
  if (!queryOk) annotate(q.inputs, queryProps, (n) => query.get(n));
  if (body === null) annotate(b.inputs, rec(own(bodySchema, "properties")), () => undefined);

  const required = [...p, ...h.inputs, ...q.inputs, ...b.inputs].slice(0, MAX_REQUIRED_INPUTS);
  const total = p.length + h.total + q.total + b.total;
  const optionalOf = (s: Rec | null, skip: (n: string) => boolean) => {
    const req = new Set(names(own(s, "required")));
    return Object.keys(rec(own(s, "properties")) ?? {})
      .slice(0, MAX_NAMES)
      .filter((n) => !req.has(n) && !skip(n) && safeName(n));
  };
  const optional = [...optionalOf(querySchema, inUrl), ...(sendsBody ? optionalOf(bodySchema, never) : [])].slice(0, MAX_OPTIONAL_NAMES);

  const unsafe = q.unsafe || b.unsafe || h.unsafe || p.length < blanks.length;
  // 項目を並べ、どれも必須と書かず、見本も無い宣言は「何も要らない」とは読まない（宛先の無いメール確認に払わせない）。
  const bodyUnmarked = sendsBody && body === null && b.total === 0;
  const queryNames = Object.keys(queryProps ?? {}).slice(0, MAX_NAMES).filter((n) => safeName(n) && !inUrl(n));
  const queryUnmarked = q.total === 0 && (!queryOk || query.size === 0) && queryNames.length > 0 && body === null;
  const bodyProps = rec(own(bodySchema, "properties"));
  const queryOpen = queryUnmarked ? queryNames.slice(0, MAX_UNMARKED).map((n) => describe("query", "", n, rec(own(queryProps, n)))) : [];
  annotate(queryOpen, queryProps, (n) => query.get(n));
  const bodyOpen = bodyUnmarked
    ? Object.keys(bodyProps ?? {}).slice(0, MAX_NAMES).filter(safeName).slice(0, MAX_UNMARKED).map((n) => describe("body", "", n, rec(own(bodyProps, n))))
    : [];
  annotate(bodyOpen, bodyProps, () => undefined);
  const unmarked = [...queryOpen, ...bodyOpen].slice(0, MAX_UNMARKED);
  const missing = [...p, ...h.inputs, ...(queryOk ? [] : q.inputs), ...(body === null ? b.inputs : [])];

  let reason: string | null = null;
  if (unsafe) reason = "declaration_unusable. A required input in the seller's declaration has a name vet402 does not repeat. Read the seller's live 402.";
  else if (p.length > 0) reason = `path_value_needed. The URL has a blank to fill first: ${listOf(p)}.`;
  else if (missing.length > 0) reason = `values_needed. Choose a value for: ${listOf(missing)}.`;
  else if (bodyUnmarked || queryUnmarked)
    reason = unmarked.length > 0
      ? "required_not_marked. The seller lists inputs and does not mark which are required."
      : "body_not_declared. The seller's declaration does not describe the body of this request.";
  const ready = reason === null;
  const outQuery = queryOk && query.size > 0 ? Object.fromEntries(query) : null;
  if (ready && outQuery === null && body === null) reason = "no_required_input. The seller's declaration marks no input as required.";
  return {
    ready,
    query: outQuery,
    body,
    content_type: contentTypeOf(schema, bodySchema, sendsBody),
    required,
    ...(total > required.length ? { required_total: total } : {}),
    optional: optional.filter((n) => !unmarked.some((u) => u.name === n)),
    ...(unmarked.length > 0 ? { unmarked } : {}),
    reason,
  };
}

/** 宣言が読めない（無い・壊れている）ときは null。投げない。 */
export function declaredCallOf(input: { url: string; method: string | null; declared: DeclaredCallSource | null | undefined }): DeclaredCall | null {
  if (!input.declared) return null;
  try {
    return build({ url: input.url, method: input.method, declared: input.declared });
  } catch {
    return null;
  }
}
