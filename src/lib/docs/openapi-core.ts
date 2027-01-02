// ============================================================
// 短い openapi（/openapi-core.json・2026-12-28・F18）。全部の口の openapi は 14 万トークンあり、AI が 1 回で読めない。
// 払う前・402 の照合・探す・払った後の 7 口だけを、配る openapi から抜いて浅くする。説明はここに短く書き、引数・答えの欄の名前と型は正典から取る。
// 大きさ（10,000 トークン以下）と、正典との欄の一致は tests/docs-friction-1228.test.ts が見る。
// 入口: coreOpenApi。
// ============================================================
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { SITE_URL } from "@/lib/site-url";

type Json = Record<string, unknown>;

/** 口ごとの説明。depth は答えの欄を何段まで残すか。 */
export const CORE_ROUTES: Readonly<Record<string, { method: "get" | "post"; about: string; depth: number; example?: Json }>> = {
  "/api/v1/check": {
    method: "get",
    depth: 2,
    about:
      `Call this before paying an x402 URL. Act on summary.do and summary.next. recommendation ALLOW: pay when recipient, asset, network and amount in the 402 you hold match verified_terms (a lower amount passes). WARN: hold the payment and read reason_codes. BLOCK: do not pay. A null recommendation or not_in_catalog true means: ${NO_RECORD_STEP}`,
  },
  "/api/v1/check/presign": {
    method: "post",
    depth: 1,
    about:
      "Compares the 402 you hold with the record, before you sign. Pay when recommendation is ALLOW, accepts[].terms_match is true for the offer you take, and the amount is under your own limit. For a POST URL send method POST.",
    example: { url: "https://api.example.com/v1/weather", method: "GET", challenge: "<PAYMENT-REQUIRED header value>" },
  },
  "/api/v1/find": {
    method: "get",
    depth: 3,
    about:
      "Sellers that delivered to vet402 in the last 30 days for a job, best first. Send exactly one of q (the job in words) or url (a seller to replace). For a budget: max_usd=0.05&pay_network=base. call_with says how to call each one. Text form: https://vet402.com/find/weather",
  },
  "/api/v1/after-pay": {
    method: "post",
    depth: 2,
    about:
      "Call this after your own wallet paid. Send network and transaction, or paymentResponse, plus the url you paid. It compares the recipient on chain with the listing and returns the delivery record and refund_basis. Whatever summary.do says, pay again only after your signed payment has expired and a later finalized block shows it unused. https://vet402.com/tx/{network}/{transaction} is the plain text form.",
  },
  // 番号を引くだけの口。払う前後の判断に使わないので、答えの欄は 1 段だけ。
  "/api/v1/resolve": {
    method: "get",
    depth: 1,
    about: "Looks up a URL, domain, address, payee_id or transaction hash and returns its vet402 ids, such as resource.observatory_id and resource.resource_id. No recommendation.",
  },
  "/api/v1/decision": {
    method: "get",
    depth: 0,
    about: "Same parameters and JSON body as GET /api/v1/check. Use it when you send an API key.",
  },
  "/api/v1/track-record": {
    method: "get",
    depth: 1,
    about: "How often content came back when vet402 sent a payment, by the result of the payment before it. Quote answer together with scope.",
  },
};

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** 最初の文だけ（200 字まで）。 */
function firstSentence(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const flat = text.replace(/\s+/g, " ").replace(/`/g, "").replace(/\s*[—;]\s*/g, ", ").trim();
  const one = /^.*?[.](?=\s|$)/.exec(flat)?.[0] ?? flat;
  // 「Since 2026-12-05.」だけの文は、短い版では何も伝えない。
  return one.length > 200 || /^Since \d{4}-\d{2}(-\d{2})?\.$/.test(one) ? undefined : one;
}

function deref(spec: Json, node: Json): Json {
  let cur = node;
  while (typeof cur.$ref === "string") {
    cur = cur.$ref.slice(2).split("/").reduce<unknown>((o, k) => (o as Json)[k], spec) as Json;
  }
  if (!Array.isArray(cur.allOf)) return cur;
  // 正典の allOf は「参照＋追加の欄」だけなので、欄を 1 つに寄せる。
  const parts = cur.allOf.filter(isObj).map((p) => deref(spec, p));
  return { ...Object.assign({}, ...parts), ...cur, allOf: undefined, properties: Object.assign({}, ...parts.map((p) => p.properties ?? {})) };
}

/** 既定で止まっている機能の答えの欄。短い版には載せない。 */
const OFF_FIELD = /off by default|trust-layer|Protect registry|capability[_ ]tags/i;

/** 90 日の読み直しの内訳。短い版には delivered_90d だけを載せ、残りと、為替の行だけの pair は全体の版に任せる。 */
const ONLY_IN_FULL = new Set(["paid_attempts_90d", "result_unseen_90d", "delivered_by_network_90d", "pair", "other_networks", "price_usd_note"]);

/** 2 つの口の答えで同じ欄。2 回書かず、components に 1 つ置いて参照する。 */
const SHARED_SCHEMAS = ["AnswerSummary", "CallWith"] as const;

/** node がそのまま指す共有の欄（$ref か、$ref 1 つだけの allOf）。 */
function sharedRef(node: unknown): string | undefined {
  if (!isObj(node)) return undefined;
  const one = Array.isArray(node.allOf) && node.allOf.length === 1 ? node.allOf[0] : node;
  const ref = isObj(one) ? one.$ref : undefined;
  return SHARED_SCHEMAS.map((n) => `#/components/schemas/${n}`).find((r) => r === ref);
}

/** 本文の形が 2 つある口（presign）は、url も渡せる { challenge, url } の形だけを載せる。 */
const wrapper = (node: Json): Json =>
  (Array.isArray(node.oneOf) ? node.oneOf.filter(isObj).find((n) => isObj(n.properties) && "challenge" in n.properties) : undefined) ?? node;

/** 欄の名前と型を depth 段まで残す。nullable は OpenAPI 3.1 の書き方（type に "null"）に直す。 */
export function shallowSchema(spec: Json, node: unknown, depth: number): Json {
  const shared = sharedRef(node);
  if (shared) return { $ref: shared };
  const s = isObj(node) ? deref(spec, wrapper(node)) : {};
  const type = typeof s.type === "string" ? s.type : undefined;
  const out: Json = {};
  if (type) out.type = s.nullable === true ? [type, "null"] : type;
  if (Array.isArray(s.enum)) out.enum = s.nullable === true && !s.enum.includes(null) ? [...s.enum, null] : s.enum;
  for (const k of ["minLength", "maxLength", "minimum", "maximum", "pattern"]) if (s[k] !== undefined) out[k] = s[k];
  // 金額の単位を決める文は、切らずに全部残す。
  const about = typeof s.description === "string" && /10\^12/.test(s.description) ? s.description : firstSentence(s.description);
  if (about) out.description = about;
  if (depth > 0 && isObj(s.properties) && Object.keys(s.properties).length > 0) {
    out.properties = Object.fromEntries(
      Object.entries(s.properties)
        .filter(([k, v]) => !ONLY_IN_FULL.has(k) && (!isObj(v) || !OFF_FIELD.test(String(v.description ?? ""))))
        .map(([k, v]) => [k, shallowSchema(spec, v, depth - 1)]),
    );
    if (Array.isArray(s.required)) out.required = s.required;
  }
  if (type === "array" && s.items !== undefined) out.items = shallowSchema(spec, s.items, depth);
  return out;
}

/** 答えの本文の一番上の説明は、口の説明の言い直しなので載せない。 */
function answerSchema(spec: Json, node: unknown, depth: number): Json {
  const { description: _same, ...schema } = shallowSchema(spec, node, depth);
  return withoutRequired(schema);
}

/** 欄の名前の言い直しか、いつからあるかだけの説明。短い版では何も伝えない。 */
const SAYS_NOTHING = /^(?:Since (?:rules )?\d{4}-|CAIP-2, e\.g\.$|How to read this field\.$|Echoed |Seller host\.$|The latest of them\.$|The limit applied\.$|SDN name of that entry\.$|Content type of body\.$|Plain-language next step\.$|The next step\.$|The page with the full rule\.$|Decision rules version|One English sentence for|The recipient paid\.$|One reason code with its sentence, |Link to a purchase row, |Says that a seller below may not|Age of the last delivery from paid tests, |Present only when query\.kind is tx|Present when window_days is 90\.$|delivered_30d per chain, as CAIP-2|Wilson 95% lower-bound formula version|Present when a url, domain, |Past purchases vet402 made of this listing |The entries of declared_pay_tos |Payments with no earlier payment |Payments whose previous payment |Pairs of judged purchases |The https URL you called\.$)/;

/** 答えの欄の required・長さ・綴りの型は、送る側の役に立たないので短い版に載せない。130 字を超える説明も、金額の単位の文のほかは全体の版に任せる（送る本文の物は残す）。 */
function withoutRequired(schema: Json): Json {
  const { required: _r, minLength: _a, maxLength: _b, minimum: _c, maximum: _d, pattern: _p, ...rest } = schema;
  if (typeof rest.description === "string" && ((rest.description.length > 130 && !/10\^12/.test(rest.description)) || SAYS_NOTHING.test(rest.description))) delete rest.description;
  return {
    ...rest,
    ...(isObj(rest.properties) ? { properties: Object.fromEntries(Object.entries(rest.properties).map(([k, v]) => [k, isObj(v) ? withoutRequired(v) : v])) } : {}),
    ...(isObj(rest.items) ? { items: withoutRequired(rest.items) } : {}),
  };
}

const json = (schema: Json, example?: unknown) => ({ "application/json": { schema, ...(example === undefined ? {} : { example }) } });

function coreOperation(spec: Json, path: string): Json {
  const { method, about, depth, example } = CORE_ROUTES[path]!;
  const op = ((spec.paths as Json)[path] as Json)[method] as Json;
  const responses: Json = {};
  for (const [code, raw] of Object.entries(op.responses as Json)) {
    const res = deref(spec, raw as Json);
    const body = ((res.content as Json | undefined)?.["application/json"] as Json | undefined)?.schema;
    responses[code] = {
      description: firstSentence(res.description) ?? `HTTP ${code}`,
      ...(code === "200"
        ? path === "/api/v1/decision" || path === "/api/v1/check"
          ? { content: json({ $ref: "#/components/schemas/Check" }) }
          : body
            ? { content: json(answerSchema(spec, body, depth)) }
            : {}
        : code === "400" // 失敗の本文はどの番号でも同じ形なので、参照は 400 に 1 回だけ。
          ? { content: json({ $ref: "#/components/schemas/Error" }) }
          : {}),
    };
  }
  const request = op.requestBody as Json | undefined;
  const requestBody = request && ((request.content as Json)["application/json"] as Json);
  return {
    operationId: op.operationId,
    description: about,
    security: path === "/api/v1/decision" || path === "/api/v1/check" ? [{}, { bearerAuth: [] }] : [],
    ...(Array.isArray(op.parameters)
      ? {
          parameters: op.parameters
            .filter(isObj)
            // 既定で止まっている絞り込みは短い版に載せない。
            .filter((p) => !/^Off by default/.test(String(p.description ?? "")))
            .map((p) => ({
              in: p.in,
              name: p.name,
              required: p.required === true,
              // decision の引数は check と同じ。口の説明がそう言うので、文は check の側に 1 回だけ置く。
              ...(path !== "/api/v1/decision" && firstSentence(p.description) ? { description: firstSentence(p.description) } : {}),
              schema: shallowSchema(spec, p.schema, 1),
              ...(p.example === undefined ? {} : { example: p.example }),
            })),
        }
      : {}),
    ...(requestBody ? { requestBody: { required: true, content: json(shallowSchema(spec, requestBody.schema, 2), example ?? requestBody.example) } } : {}),
    responses,
  };
}

/** spec は servedOpenApi() の値。 */
export function coreOpenApi(spec: Json): Json {
  const check = (((((spec.paths as Json)["/api/v1/check"] as Json).get as Json).responses as Json)["200"] as Json).content as Json;
  return {
    openapi: "3.1.0",
    info: {
      title: "vet402 core API",
      version: (spec.info as Json).version,
      description: `Seven routes: check a seller before paying, compare its 402, find a seller, check a payment after paying. A failure at any status has the body Error. ${freeRangeSentence()} The full file with every public route is ${SITE_URL}/openapi.json (about 155,000 tokens) and ${SITE_URL}/openapi.yaml (about 210,000 tokens).`,
    },
    servers: [{ url: SITE_URL }],
    paths: Object.fromEntries(Object.entries(CORE_ROUTES).map(([path, { method }]) => [path, { [method]: coreOperation(spec, path) }])),
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
      schemas: {
        Check: answerSchema(spec, (check["application/json"] as Json).schema, CORE_ROUTES["/api/v1/check"]!.depth),
        ...Object.fromEntries(SHARED_SCHEMAS.map((n) => [n, withoutRequired(shallowSchema(spec, deref(spec, { $ref: `#/components/schemas/${n}` }), 1))])),
        Error: {
          type: "object",
          properties: {
            error: { type: "string", description: "A stable code, such as invalid_url." },
            message: { type: "string" },
            documentation: { type: "string" },
          },
          required: ["error"],
        },
      },
    },
  };
}
