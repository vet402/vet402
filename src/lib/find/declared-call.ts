// ============================================================
// 売り手の宣言から、要求の作り方を組み立てる（2026-12-28）。find の call_with と、check の call_with が同じ関数を使う。
// 入口: declaredCallOf。DB も外も読まない。
//
// 材料は 2 つだけ:
//   declaredSchema  x402_endpoints.declared_schema（売り手の bazaar.schema）。必須の名前・型・説明・見本の値。
//   declaredInput   x402_endpoints.declared_input の queryParams。購入の回が送る規則（declared-input-rules.ts）を
//                   通った見本だけが、毎日の取り込みで入る。ここでも同じ規則をもう一度通す。
// 購入の行に残した 402 の原文（内部専用の列）は読まない。本文の見本の値はそこにしか無いので、POST は必須の一覧だけになることが多い。
//
// 守ること:
//   - 値を作らない。const・example・examples・default と、保存済みの見本だけ。enum は選択肢として見せ、値には選ばない。
//   - 名前・説明・値は売り手の文字。名前は字の種類で、説明は seller-text.ts で、値は safeExample で絞る。
//   - 必須が全部そろわない見本は query / body に入れない（半分の要求で払わせない）。
//   - ready は、必須がそろったと宣言から確かに言える時だけ true。分からない・空欄・選択肢の外・読めない書き方は false。
//     「必須は無い」と書くのも、宣言がそう書いている時（required: [] / 空の properties / additionalProperties: false）だけ。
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
/** 並べた入力のどれが必須かを書かない宣言。無料の口は namedUnmarked が名前まで言う。 */
export const REQUIRED_NOT_MARKED = "required_not_marked. The seller lists inputs and does not mark which are required.";

/** 見本を写さない理由（example_withheld）。有料の答えの文。無料の答えは withheldText が、当たった理由だけを言う。 */
export const WITHHELD_WHY = "A withheld example looks like a key, personal data, a link or an instruction, or is too long.";
const WITHHELD_AS = {
  key: "looks like a key",
  personal: "looks like personal data",
  link: "holds a link where none belongs",
  instruction: "reads like an instruction",
  long: "is too long",
  deep: "is nested too deep",
  unreadable: "holds characters vet402 does not repeat",
} as const;
export type WithheldWhy = keyof typeof WITHHELD_AS;
/** 当たった理由だけを言う文。見本の中身は書かない。 */
export function withheldText(why: readonly WithheldWhy[]): string {
  const said = [...new Set(why)].map((w) => WITHHELD_AS[w]);
  return said.length === 0 ? WITHHELD_WHY : `The seller's example is left out because it ${said.join(" and ")}.`;
}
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
  /** one_of を上限で切った時だけ、売り手が並べた値の数。無料の答えだけ（withoutChoiceTotals）。 */
  one_of_total?: number;
  /** query / body を埋められなかったときだけ、この項目の宣言の見本。 */
  example?: unknown;
  /** 鍵や個人の情報に見える見本を出さなかった。 */
  example_withheld?: true;
  /** 出さなかった理由の名。答えには欄として出さず、無料の答えの reason の文が使う。 */
  withheld_why?: WithheldWhy;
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
  /** 要求の全体の見本を出さなかった理由の名。答えには欄として出さない。 */
  withheld_why?: WithheldWhy;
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

/** 必須の名前。標準の配列と、項目の中に required: true と書く古い形の両方。 */
function requiredOf(schema: Rec | null): string[] {
  const props = rec(own(schema, "properties"));
  const inField = Object.keys(props ?? {}).slice(0, MAX_NAMES).filter((n) => own(rec(own(props, n)), "required") === true);
  return [...new Set([...names(own(schema, "required")), ...inField])];
}

const COMBINERS = ["allOf", "anyOf", "oneOf", "not", "if", "then", "else", "dependentSchemas", "dependencies", "patternProperties"];

/** 必須がどれかを、この読み方では言い切れない書き方（組み合わせの中の必須・参照・数だけの条件・壊れた required）。 */
function requiredUnclear(schema: Rec | null): boolean {
  if (!schema) return false;
  const required = own(schema, "required");
  if (required !== undefined && typeof required !== "boolean") {
    if (!Array.isArray(required) || required.length > MAX_NAMES || required.some((x) => typeof x !== "string")) return true;
  }
  if (Object.keys(rec(own(schema, "properties")) ?? {}).length > MAX_NAMES) return true;
  if (["$ref", "$dynamicRef", "dependentRequired"].some((k) => own(schema, k) !== undefined)) return true;
  const min = own(schema, "minProperties");
  if (min !== undefined && min !== 0) return true;
  return COMBINERS.some((k) => {
    const v = own(schema, k);
    return v !== undefined && /"(?:required|\$ref|\$dynamicRef|dependentRequired|minProperties)":/.test(JSON.stringify(v) ?? "");
  });
}

/** 「ここに入れる」と書いただけの文字（空・型の名前・{address}・<address>・:address・YOUR_KEY）。値ではない。 */
const BLANK_TEXT = /^(?:\{[A-Za-z_][\w.-]*\}|<[A-Za-z_][\w .-]*>|:[A-Za-z_]\w*|\[[A-Za-z_]\w*\]|your[_-][\w-]+)$/i;
/** 値の代わりに説明や省略を書いた文字（required (example: base)・0x...・0xd8dA...・eyJhbGci...・your prompt here・replace-with-…・<…>）。 */
const NOT_A_VALUE =
  /^\(?(?:required|optional)\s*[-–—:.,(]|^(?:0x[0-9a-f]*|eyJ[\w-]*)(?:\.{3}|…)[0-9a-f]*$|^your\s[\w\s]{1,30}\shere$|^replace[-_\s]with\b|^<[A-Za-z_][^<>/]*\s[^<>]*>$|^x{3,}$|^(?:\.{3}|…)$/i;
const isBlankText = (v: string): boolean => v.trim() === "" || isTypePlaceholder(v) || BLANK_TEXT.test(v.trim()) || NOT_A_VALUE.test(v.trim());

/** 値が宣言の選択肢・const の中にあるか。クエリの値は文字で届くので、字で比べる。 */
function isChoice(field: Rec | null, v: unknown): boolean {
  const same = (x: unknown) => x === v || (typeof x !== "object" && typeof v !== "object" && String(x) === String(v)) || JSON.stringify(x) === JSON.stringify(v);
  const choices = own(field, "enum");
  if (Array.isArray(choices) && choices.length > 0 && !choices.some(same)) return false;
  const only = own(field, "const");
  return only === undefined || same(only);
}

/** 値が、宣言の必須（入れ子も）と選択肢を満たすと言い切れるか。 */
function fits(field: Rec | null, v: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH * 2 || !isUsableValue(v) || !isChoice(field, v)) return false;
  if (typeof v !== "object") return true;
  if (requiredUnclear(field)) return false;
  if (Array.isArray(v)) {
    const items = rec(own(field, "items"));
    return items === null || v.every((x) => fits(items, x, depth + 1));
  }
  const value = rec(v)!;
  const props = rec(own(field, "properties"));
  const required = requiredOf(field);
  return (
    required.every((n) => own(value, n) !== undefined && own(value, n) !== null) &&
    Object.keys(value).every((n) => {
      const inner = own(value, n);
      const f = rec(own(props, n));
      return (inner === null && !required.includes(n)) || f === null || fits(f, inner, depth + 1);
    })
  );
}

const SECRET_NAME =
  /(api[_-]?key|secret|passw|passphrase|private[_-]?key|access[_-]?token|refresh[_-]?token|^auth$|authorization|bearer|credential|session|cookie|mnemonic|seed[_-]?phrase|jwt|ssn|passport[_-]?(?:no|num|number|id)|signature)/i;
const PHONE_NAME = /(phone|mobile|msisdn|whatsapp|^tel$)/i;
const KEY_SHAPE = /\b(?:ghp|gho|xox[a-z]|sk|rk|pk|whsec|glpat|github_pat)[_-][A-Za-z0-9_-]{12,}|-----BEGIN /;
const EMAIL = /[^\s@"'<>]+@([^\s@"'<>]+\.[^\s@"'<>]+)/;
const EXAMPLE_MAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const URL_NAME = /(url|uri|link|href|domain|website|site|host|endpoint|image|img|photo|audio|video|file|media|source|src|page|resource|feed|repo)/i;

/** 見本の文字列を出さない理由。出してよければ null。鍵・個人の情報・指示・制御文字・長すぎる物・場違いなリンクは出さない。 */
function whyNotString(name: string, v: string): WithheldWhy | null {
  if (Array.from(v).length > MAX_VALUE_CHARS) return "long";
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(v)) return "unreadable";
  // ログ用の伏せ字は URL を丸ごと伏せるので、:// を外してから鍵の形だけを見る（URL そのものは下で項目名と照らす）。
  const plain = v.replace(/:\/\//g, " ");
  if (hasInstructionText(v)) return "instruction";
  const mail = EMAIL.exec(v);
  const personalMail = mail !== null && !EXAMPLE_MAIL_DOMAIN.test(mail[1]!);
  // メールの住所もログの伏せ字に当たるので、鍵より先に見る。
  if (KEY_SHAPE.test(v) || redactSecretsForLog(plain) !== plain) return personalMail && !KEY_SHAPE.test(v) ? "personal" : "key";
  // 送金の指示に読める文（宛先のアドレス・金額と通貨が、文の中にある）。
  if (/\s/.test(v) && (/0x[0-9a-fA-F]{40}/.test(v) || /\b\d+(?:\.\d+)?\s*(?:USDC|USDT|USD|ETH|SOL)\b/i.test(v))) return "instruction";
  if (personalMail) return "personal";
  if (PHONE_NAME.test(name) && (v.match(/\d/g)?.length ?? 0) >= 8) return "personal";
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
    if (!URL_NAME.test(name) || !URL.canParse(v)) return "link";
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol) || u.username !== "" || u.password !== "") return "link";
  }
  return null;
}

const firstWhy = <T>(items: readonly T[], why: (item: T) => WithheldWhy | null): WithheldWhy | null => {
  for (const item of items) {
    const w = why(item);
    if (w) return w;
  }
  return null;
};

/** 値の全部の葉が whyNotString を通り、項目名が鍵の名でなく、全体が上限に収まれば null。そうでなければ、最初に当たった理由。 */
function whyNotExample(name: string, value: unknown, depth = 0): WithheldWhy | null {
  if (SECRET_NAME.test(name)) return "key";
  if (depth > MAX_DEPTH) return "deep";
  if (typeof value === "string") return whyNotString(name, value);
  if (typeof value === "number") return !Number.isFinite(value) ? "unreadable" : PHONE_NAME.test(name) && Math.abs(value) >= 1e7 ? "personal" : null;
  if (typeof value === "boolean") return null;
  if (Array.isArray(value)) return value.length > MAX_NAMES ? "long" : firstWhy(value, (x) => whyNotExample(name, x, depth + 1));
  const r = rec(value);
  if (!r) return "unreadable";
  const keys = Object.keys(r);
  return keys.length > MAX_NAMES ? "long" : firstWhy(keys, (k) => (safeName(k) ? whyNotExample(k, r[k], depth + 1) : "unreadable"));
}
const safeExample = (name: string, value: unknown): boolean => whyNotExample(name, value) === null;

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? "", "utf8");

function isUsableValue(v: unknown): boolean {
  if (v === undefined || v === null || isTypePlaceholder(v)) return false;
  if (typeof v === "string") return !isBlankText(v);
  if (Array.isArray(v)) return v.length > 0 && v.every(isUsableValue);
  const r = rec(v);
  if (r) return Object.keys(r).length > 0 && Object.values(r).every((x) => x === null || isUsableValue(x));
  return true;
}

const DESCRIPTION_HINT = /\be\.g\.|\(default\b|for example\b/i;

/** 見本の欄に売り手の説明文が入っているなど、値として送ってはいけない文字。 */
export function valueLooksLikeFieldDescription(field: Rec | null, v: unknown): boolean {
  // 欄の宣言が無い見本（queryParams に名前と説明文だけを書く売り手）は、文の形だけで見る。
  if (field === null) return typeof v === "string" && DESCRIPTION_HINT.test(v);
  const typeHint = typeOf(field);
  if (typeof v === "string") {
    const s = v.trim();
    if (DESCRIPTION_HINT.test(s)) return true;
    const desc = own(field, "description");
    if (typeof desc === "string" && desc.trim().replace(/\s+/g, " ") === s.replace(/\s+/g, " ")) return true;
    if ((typeHint === "number" || typeHint === "integer") && (v === "" || !/^-?\d+(\.\d+)?$/.test(s))) return true;
    return false;
  }
  if ((typeHint === "number" || typeHint === "integer") && typeof v !== "number") return true;
  return false;
}

/** 宣言の値の欄に書かれていた説明文。値としては使わず、note に添える。 */
function describedText(field: Rec | null): string | undefined {
  const examples = own(field, "examples");
  for (const v of [own(field, "const"), own(field, "example"), Array.isArray(examples) ? examples[0] : undefined, own(field, "default")]) {
    if (typeof v === "string" && v.trim() !== "" && valueLooksLikeFieldDescription(field, v)) return v;
  }
  return undefined;
}

/** 宣言に書いてある値。const・example・examples の1つ目・default の順。enum からは選ばない。 */
function declaredValue(field: Rec | null): unknown {
  const examples = own(field, "examples");
  for (const v of [own(field, "const"), own(field, "example"), Array.isArray(examples) ? examples[0] : undefined, own(field, "default")]) {
    if (isUsableValue(v) && isChoice(field, v) && !valueLooksLikeFieldDescription(field, v)) return v;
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
  if (choices) {
    item.one_of = choices;
    const total = (own(field, "enum") as unknown[]).length;
    if (total > choices.length) item.one_of_total = total;
  }
  return item;
}

type Walk = { inputs: RequiredInput[]; total: number; unsafe: boolean; unclear: boolean };

/** 必須の項目を平らにする。必須の object と、object の配列は、その中の必須も並べる。 */
function walkRequired(schema: Rec | null, place: InputPlace, prefix: string, depth: number, out: Walk, skip: (name: string) => boolean): void {
  const props = rec(own(schema, "properties"));
  if (requiredUnclear(schema)) out.unclear = true;
  for (const name of requiredOf(schema)) {
    if (out.total >= MAX_NODES) {
      out.unclear = true;
      return;
    }
    if (depth === 0 && skip(name)) continue;
    if (!safeName(name)) {
      out.unsafe = true;
      continue;
    }
    out.total++;
    const field = rec(own(props, name));
    if (out.inputs.length < MAX_REQUIRED_INPUTS) out.inputs.push(describe(place, prefix, name, field));
    if (requiredUnclear(field)) out.unclear = true;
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
  const required = requiredOf(field);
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

/** 区切りの中の空欄。{id}・<id> は途中でも、:id は頭か - . ~ の後、[id] は区切りの全部。 */
const PATH_BLANK = /\{([^{}]+)\}|<([^<>]+)>|(?:^|[-.~]):([A-Za-z_]\w*)|^\[([^[\]]+)\](?=\.\w+$|$)|^(your[_-]\w+)$/gi;

/** URL の道に残っている、値を入れる場所（:id・:id.json・{id}・[id]・*）。埋まった例ではない。 */
export function pathBlanks(url: string): string[] {
  if (!URL.canParse(url)) return [];
  return new URL(url).pathname.split("/").flatMap((seg) => {
    let s = seg;
    try {
      s = decodeURIComponent(seg);
    } catch {
      // 壊れた % 符号は、そのままの字で読む。
    }
    if (/^\*{1,2}$/.test(s)) return ["path"];
    return [...s.matchAll(PATH_BLANK)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5])!);
  });
}

/** URL のクエリの値が空欄か（空・{address}・途中の {address}）。 */
const isQueryBlank = (v: string): boolean => isBlankText(v) || /\{[A-Za-z_][\w.-]*\}|<[A-Za-z_][\w.-]*>/.test(v);

const KNOWN_INPUT = new Set(["type", "method", "queryParams", "body", "bodyType", "headers", "pathParams", "path", "discoverable", "description", "example"]);
const UNCLEAR = "declaration_unusable. vet402 could not tell from the seller's declaration which inputs are required. Read the seller's live 402.";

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

  const inputProps = rec(own(inputSchema, "properties"));
  const closed = own(inputSchema, "additionalProperties") === false;
  const queryProps = rec(own(querySchema, "properties"));
  const bodyProps = rec(own(bodySchema, "properties"));
  const pathSchema = rec(declaredInputProperty(schema, "pathParams"));
  const queryRequired = requiredOf(querySchema);
  const listedIn = (props: Rec | null) => Object.keys(props ?? {}).slice(0, MAX_NAMES);

  // URL に既にあるクエリ。空欄と、宣言の選択肢に無い値は、値として数えない。
  const urlQuery = URL.canParse(url) ? [...new URL(url).searchParams] : [];
  const fieldOf = (name: string) => rec(own(queryProps, listedIn(queryProps).find((n) => foldQueryName(n) === foldQueryName(name)) ?? name));
  const urlBlanks = [...new Set(urlQuery.filter(([k, v]) => isQueryBlank(v) || !isChoice(fieldOf(k), v)).map(([k]) => k))];
  const inUrlNames = new Set(urlQuery.map(([k]) => foldQueryName(k)));
  const inUrl = (name: string) => inUrlNames.has(foldQueryName(name));
  const never = () => false;

  const q: Walk = { inputs: [], total: 0, unsafe: false, unclear: false };
  walkRequired(querySchema, "query", "", 0, q, inUrl);
  const b: Walk = { inputs: [], total: 0, unsafe: false, unclear: false };
  if (sendsBody) walkRequired(bodySchema, "body", "", 0, b, never);
  const h: Walk = { inputs: [], total: 0, unsafe: false, unclear: false };
  walkRequired(headerSchema, "header", "", 0, h, (name) => IGNORED_HEADERS.has(name.toLowerCase()));
  const blanks = pathBlanks(url);
  const p: RequiredInput[] = [
    ...blanks.filter(safeName).map((name): RequiredInput => {
      const field = rec(own(rec(own(pathSchema, "properties")), name));
      return field ? describe("path", "", name, field) : { in: "path", name, type: "string" };
    }),
    ...urlBlanks.filter(safeName).map((name) => describe("query", "", name, fieldOf(name))),
  ];
  const holes = blanks.length + urlBlanks.length;

  // クエリ: 保存済みの見本に、宣言の値で足りない必須を足す。1つでも欠けるか出せない値があれば、まとめて使わない。
  // 選択肢に無い見本の値は使わない。
  const query = new Map<string, string | number | boolean>(
    sample.filter(([k, v]) => {
      const field = rec(own(queryProps, k));
      return fits(field, v) && !valueLooksLikeFieldDescription(field, v);
    }),
  );
  for (const name of queryRequired) {
    if (inUrl(name) || query.has(name)) continue;
    const v = declaredValue(rec(own(queryProps, name)));
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") query.set(name, v);
  }
  // 見本の欄に説明文が入っていた入力。値としては出さず、その文を説明として添える。
  const described = new Map(sample.filter(([k, v]) => valueLooksLikeFieldDescription(rec(own(queryProps, k)), v)));
  const queryMissing = queryRequired.some((n) => !inUrl(n) && !query.has(n));
  const queryWhy = bytes([...query]) > MAX_EXAMPLE_BYTES ? "long" : firstWhy([...query], ([k, v]) => (safeName(k) ? whyNotExample(k, v) : "unreadable"));
  const queryWithheld = queryWhy !== null;
  const queryOk = !queryMissing && !queryWithheld;

  // 本文: 宣言全体の見本か、必須の項目の値がそろった物。
  const whole = declaredValue(bodySchema);
  const candidate =
    whole !== undefined && fits(bodySchema, whole) ? whole : assemble(bodySchema && { properties: bodyProps, required: requiredOf(bodySchema) }, 0, { nodes: MAX_NODES });
  const built = candidate !== undefined && fits(bodySchema, candidate) ? candidate : undefined;
  const bodyWithheld = built !== undefined && (bytes(built) > MAX_EXAMPLE_BYTES || !safeExample("body", built));
  const body = sendsBody && built !== undefined && !bodyWithheld ? built : null;

  // query / body に入らなかった必須には、項目ごとに見本か「出さなかった」印を付ける。
  const annotate = (items: RequiredInput[], props: Rec | null, sampleOf: (name: string) => unknown) => {
    for (const item of items) {
      const field = rec(own(props, item.name));
      const v = sampleOf(item.name) ?? declaredValue(field);
      if (v === undefined || v === null) continue;
      const why = bytes(v) > MAX_VALUE_CHARS ? "long" : whyNotExample(item.name, v);
      if (why === null) item.example = v;
      else Object.assign(item, { example_withheld: true, withheld_why: why });
    }
  };
  if (!queryOk) annotate(q.inputs, queryProps, (n) => query.get(n));
  const headerProps = rec(own(headerSchema, "properties"));
  const noted = (props: Rec | null, sampleText?: Map<string, unknown>) => (item: RequiredInput): RequiredInput => {
    const note = item.note ? null : sellerNote(sampleText?.get(item.name) ?? describedText(rec(own(props, item.name))));
    return note ? { ...item, note } : item;
  };
  const noteQuery = noted(queryProps, described);
  const noteBody = noted(bodyProps);
  const noteHeader = noted(headerProps);
  q.inputs = q.inputs.map(noteQuery);
  b.inputs = b.inputs.map(noteBody);
  h.inputs = h.inputs.map(noteHeader);
  if (body === null) annotate(b.inputs, bodyProps, () => undefined);

  const required = [...p, ...h.inputs, ...q.inputs, ...b.inputs].slice(0, MAX_REQUIRED_INPUTS);
  const total = p.length + h.total + q.total + b.total;
  const optionalOf = (s: Rec | null, skip: (n: string) => boolean) => {
    const req = new Set(requiredOf(s));
    return listedIn(rec(own(s, "properties"))).filter((n) => !req.has(n) && !skip(n) && safeName(n));
  };
  const optional = [...optionalOf(querySchema, inUrl), ...(sendsBody ? optionalOf(bodySchema, never) : [])].slice(0, MAX_OPTIONAL_NAMES);

  // 項目を並べて、どれが必須かを書かない宣言。並んだ項目の全部に値がある時か、required: [] と書いて見本がある時だけ足りる
  // （宛先の無いメール確認に払わせない。見本の1つの項目だけで「そろった」と言わない）。
  const open = (s: Rec | null, has: (n: string) => boolean, sampled: boolean): boolean => {
    const listed = listedIn(rec(own(s, "properties")));
    if (requiredOf(s).length > 0 || listed.every(has)) return false;
    return !(sampled && Array.isArray(own(s, "required")));
  };
  const queryHas = (n: string) => inUrl(n) || (queryOk && query.has(n));
  const queryUnmarked = open(querySchema, queryHas, queryOk && query.size > 0);
  const bodyRec = rec(body);
  const bodyUnmarked =
    sendsBody && b.total === 0 && (body === null || listedIn(bodyProps).length === 0 || open(bodySchema, (n) => own(bodyRec, n) !== undefined, true));
  const headerListed = listedIn(rec(own(headerSchema, "properties"))).filter((n) => !IGNORED_HEADERS.has(n.toLowerCase()));
  const headerUnmarked = requiredOf(headerSchema).length === 0 && !Array.isArray(own(headerSchema, "required")) && headerListed.length > 0;

  const openOf = (on: boolean, place: InputPlace, listed: string[], props: Rec | null) =>
    on ? listed.filter(safeName).slice(0, MAX_UNMARKED).map((n) => describe(place, "", n, rec(own(props, n)))) : [];
  const queryOpen = openOf(queryUnmarked, "query", listedIn(queryProps).filter((n) => !queryHas(n)), queryProps);
  annotate(queryOpen, queryProps, (n) => query.get(n));
  const describedOpen = [...described.keys()]
    .filter((n) => safeName(n) && !queryRequired.includes(n) && !queryOpen.some((u) => u.name === n))
    .map((n) => describe("query", "", n, rec(own(queryProps, n))));
  const bodyOpen = openOf(bodyUnmarked, "body", listedIn(bodyProps).filter((n) => own(bodyRec, n) === undefined), bodyProps);
  annotate(bodyOpen, bodyProps, () => undefined);
  const headerOpen = openOf(headerUnmarked, "header", headerListed, rec(own(headerSchema, "properties")));
  const unmarked = [...[...queryOpen, ...describedOpen].map(noteQuery), ...bodyOpen.map(noteBody), ...headerOpen.map(noteHeader)].slice(0, MAX_UNMARKED);

  // GET なのに入力を本文に書いた宣言。同じ名前が URL かクエリにあれば足りる。
  const bodyNames = sendsBody ? [] : requiredOf(bodySchema).length > 0 || Array.isArray(own(bodySchema, "required")) ? requiredOf(bodySchema) : listedIn(bodyProps);
  const sentAs = (n: string) => query.get(n) ?? urlQuery.find(([k]) => foldQueryName(k) === foldQueryName(n))?.[1];
  const badForBody = sendsBody ? [] : listedIn(bodyProps).filter((n) => queryHas(n) && !fits(rec(own(bodyProps, n)), sentAs(n)));
  const strayBody = [...new Set([...bodyNames.filter((n) => !queryHas(n)), ...badForBody])];
  const inputRequired = names(own(inputSchema, "required"));
  const bodyOnGet = !sendsBody && (strayBody.length > 0 || (bodyNames.length === 0 && inputRequired.includes("body")));

  // 宣言のどこかが、必須を言い切れない書き方か、この読み方の知らない入れ物を使っている。
  const methodField = rec(own(inputProps, "method"));
  const unclear =
    q.unclear || b.unclear || h.unclear || requiredUnclear(inputSchema) || requiredUnclear(pathSchema) || (!sendsBody && requiredUnclear(bodySchema)) ||
    Object.keys(inputProps ?? {}).some((k) => !KNOWN_INPUT.has(k)) ||
    inputRequired.some((k) => !KNOWN_INPUT.has(k) || (own(inputProps, k) === undefined && !["type", "method", "bodyType"].includes(k))) ||
    (method !== null && methodField !== null && !isChoice(methodField, method)) ||
    (own(inputProps, "queryParams") !== undefined && querySchema === null);
  // クエリの説明が無い GET は、ほかに何も足せないと宣言が書いている時だけ「入力なし」と読む。
  const querySaid = querySchema !== null ? queryProps !== null || own(querySchema, "additionalProperties") === false : closed || body !== null;
  const pathNames = [...new Set([...requiredOf(pathSchema), ...listedIn(rec(own(pathSchema, "properties")))])].filter((n) => !blanks.includes(n));

  const missing = [...h.inputs, ...(queryOk ? [] : q.inputs), ...(body === null ? b.inputs : [])];
  let reason: string | null = null;
  if (q.unsafe || b.unsafe || h.unsafe || p.length < holes)
    reason = "declaration_unusable. A required input in the seller's declaration has a name vet402 does not repeat. Read the seller's live 402.";
  else if (blanks.length > 0) reason = `path_value_needed. The URL has a blank to fill first: ${listOf(p)}.`;
  else if (p.length > 0 || missing.length > 0) reason = `values_needed. Choose a value for: ${listOf([...p, ...missing])}.${missing.some((m) => m.example_withheld) ? ` ${WITHHELD_WHY}` : ""}`;
  else if (bodyOnGet)
    reason = `body_on_get. The seller describes body inputs${strayBody.some(safeName) ? ` (${strayBody.filter(safeName).slice(0, 5).join(", ")})` : ""} and the catalog lists this URL as GET. Read the seller's live 402.`;
  else if (unclear) reason = UNCLEAR;
  else if (sendsBody && body === null && bodyUnmarked && bodyOpen.length === 0)
    reason = "body_not_declared. The seller's declaration does not describe the body of this request.";
  else if (queryUnmarked || bodyUnmarked || headerUnmarked || describedOpen.length > 0) reason = REQUIRED_NOT_MARKED;
  else if (queryWithheld) reason = `example_withheld. vet402 does not repeat the example the seller declares for this request. ${WITHHELD_WHY}`;
  else if (!querySaid) reason = UNCLEAR;
  else if (method === null) reason = "method_unknown. The catalog row has no HTTP method.";
  const ready = reason === null;
  const outQuery = queryOk && query.size > 0 ? Object.fromEntries(query) : null;

  // URL に入っている値は、目録の見本。呼ぶ側の値ではない。
  const said = [...urlQuery.map(([k]) => k).filter((k) => !urlBlanks.includes(k) && fieldOf(k) !== null), ...pathNames].filter(safeName);
  const unsaid = urlQuery.map(([k]) => k).filter((k) => !urlBlanks.includes(k) && fieldOf(k) === null && safeName(k));
  const namesOf = (list: string[]) => [...new Set(list)].slice(0, 5).join(", ");
  const urlNote = [
    ...(said.length > 0 ? [`The value in the URL for ${namesOf(said)} is an example. Put in your own before you pay.`] : []),
    ...(unsaid.length > 0 ? [`The URL also sets ${namesOf(unsaid)}, which the seller does not describe. Check it before you pay.`] : []),
  ].join(" ");
  if (urlNote) reason = `${reason ?? "value_in_url."} ${urlNote}`;
  else if (ready && outQuery === null && body === null) reason = "no_required_input. The seller's declaration marks no input as required.";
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
    ...(queryWhy ? { withheld_why: queryWhy } : {}),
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
