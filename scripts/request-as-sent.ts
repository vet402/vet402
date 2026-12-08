// 売り手に頼まれた測り直しで vet402 が送った有料の要求を、行と 402 の記録から組み立て直して JSON で出す（2026-12-08）。
// 読むだけ: 接続は default_transaction_read_only=on で開き、読み取り専用でなければ止まる。売り手には何も送らない。
// 支払いヘッダーの値・署名・payment_payload は読まない（payment_payload からは headerName だけを読む）。
// 規則と断る条件は src/lib/observatory/request-as-sent.ts、手順は docs/operations/request-as-sent.md。
//
// 使い方:
//   ./node_modules/.bin/tsx scripts/request-as-sent.ts <purchase_id> [--any] [--db-url-file <path>] [--max-key-orders <n>]
//   接続先は --db-url-file のファイルの DATABASE_URL= 行、無ければ環境変数 DATABASE_URL。
// 終了コード: 0 = verified: true、1 = 断った／verified: false、2 = 使い方・接続の誤り。
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { integrity13EffectiveMs } from "@/lib/decision/rules-version";
import { VET402_L1_USER_AGENT } from "@/lib/observatory/blind-purchase";
import { OPERATOR_SOURCE, operatorExampleBody } from "@/lib/observatory/operator-listings";
import { PAY_SKILLS_SOURCE, paySkillsExampleBody } from "@/lib/observatory/pay-skills-listings";
import { buildRequestAsSent, DEFAULT_MAX_KEY_ORDERS, type RequestAsSentRow } from "@/lib/observatory/request-as-sent";
import { SELLER_RETEST_REQUESTS } from "@/lib/observatory/seller-retest-requests";

const args = process.argv.slice(2);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function flag(name: string): string | null {
  const i = args.indexOf(name);
  const value = i >= 0 ? args[i + 1] : undefined;
  return value && !value.startsWith("--") ? value : null;
}

function usage(msg: string): never {
  console.error(msg);
  console.error("usage: tsx scripts/request-as-sent.ts <purchase_id> [--any] [--db-url-file <path>] [--max-key-orders <n>]");
  process.exit(2);
}

function databaseUrl(): string {
  const file = flag("--db-url-file");
  if (file) {
    const line = readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
    if (!line) usage("DATABASE_URL= line not found in --db-url-file");
    return line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
  }
  const env = process.env.DATABASE_URL;
  if (!env) usage("DATABASE_URL is not set and --db-url-file is not given");
  return env;
}

type Row = {
  id: string;
  attempted_at: Date;
  status: string;
  network: string | null;
  payer: string | null;
  blind: boolean;
  auth_state: "none" | "presign" | "signed";
  request_query: unknown;
  request_query_sha256: unknown;
  request_body: unknown;
  request_body_sha256: unknown;
  selection: unknown;
  seller_request_id: unknown;
  protocol: unknown;
  request_user_agent_kind: unknown;
  challenge_402: unknown;
  payment_header_name: string | null;
  resource_url: string;
  method: string | null;
  source: string;
};

async function main(): Promise<number> {
  const id = args.find((a) => !a.startsWith("--") && UUID_RE.test(a));
  if (!id) usage("purchase_id (uuid) is required");
  const maxRaw = flag("--max-key-orders");
  const maxKeyOrders = maxRaw ? Number(maxRaw) : DEFAULT_MAX_KEY_ORDERS;
  if (!Number.isInteger(maxKeyOrders) || maxKeyOrders < 1) usage("--max-key-orders must be a positive integer");

  const sql = postgres(databaseUrl(), { max: 1, connection: { default_transaction_read_only: "on" } as Record<string, string> });
  try {
    // 接続の既定値はプーラーが落とすことがあるので、読み取り専用のトランザクションの中で読み、中で確かめる。
    const rows = await sql.begin("read only", async (tx) => {
      const ro = await tx<{ transaction_read_only: string }[]>`SHOW transaction_read_only`;
      if (ro[0]?.transaction_read_only !== "on") throw new Error("refusing: the transaction is not read-only");
      // 読む列を絞る: raw_response_meta は要るキーだけ（Gateway の行は署名を持つ）、payment_payload は headerName だけ、
      // auth_nonce と blind_* は在るかどうかだけ。
      return tx<Row[]>`
        SELECT pu.id, pu.attempted_at, pu.status, pu.network, pu.payer,
               (pu.blind_until IS NOT NULL OR pu.blind_salt IS NOT NULL) AS blind,
               CASE WHEN pu.auth_nonce IS NULL THEN 'none' WHEN pu.auth_nonce LIKE 'presign:%' THEN 'presign' ELSE 'signed' END AS auth_state,
               pu.raw_response_meta->'requestQuery' AS request_query,
               pu.raw_response_meta->'requestQuerySha256' AS request_query_sha256,
               pu.raw_response_meta->'requestBody' AS request_body,
               pu.raw_response_meta->'requestBodySha256' AS request_body_sha256,
               pu.raw_response_meta->'selection' AS selection,
               pu.raw_response_meta->'sellerRequestId' AS seller_request_id,
               pu.raw_response_meta->'protocol' AS protocol,
               pu.raw_response_meta->'requestUserAgentKind' AS request_user_agent_kind,
               pu.challenge_402,
               pu.payment_payload->>'headerName' AS payment_header_name,
               e.resource_url, e.method, e.source
        FROM x402_l1_purchases pu
        JOIN x402_endpoints e ON e.id = pu.endpoint_id
        WHERE pu.id = ${id}
      `;
    });
    const r = rows[0];
    if (!r) {
      console.log(JSON.stringify({ purchaseId: id, refused: true, reason: "purchase_not_found" }, null, 2));
      return 1;
    }
    const row: RequestAsSentRow = {
      id: r.id,
      attemptedAt: new Date(r.attempted_at),
      status: r.status,
      network: r.network,
      payer: r.payer,
      blind: r.blind,
      authNonce: r.auth_state,
      meta: {
        requestQuery: r.request_query,
        requestQuerySha256: r.request_query_sha256,
        requestBody: r.request_body,
        requestBodySha256: r.request_body_sha256,
        selection: r.selection,
        sellerRequestId: r.seller_request_id,
        protocol: r.protocol,
        requestUserAgentKind: r.request_user_agent_kind,
      },
      challengeEvidence: r.challenge_402,
      paymentHeaderName: r.payment_header_name,
    };
    const result = buildRequestAsSent(
      row,
      { resourceUrl: r.resource_url, method: r.method, source: r.source },
      {
        any: args.includes("--any"),
        sellerRequests: SELLER_RETEST_REQUESTS,
        integrity13EffectiveMs: integrity13EffectiveMs(),
        operatorExampleBody: (u) => operatorExampleBody(u),
        paySkillsExampleBody: (u) => paySkillsExampleBody(u),
        operatorSource: OPERATOR_SOURCE,
        paySkillsSource: PAY_SKILLS_SOURCE,
        vet402UserAgent: VET402_L1_USER_AGENT,
        maxKeyOrders,
      },
    );
    console.log(JSON.stringify(result, null, 2));
    return !result.refused && result.verified ? 0 : 1;
  } finally {
    await sql.end();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    // 接続の誤りの文に接続先が載ることがあるので、URL の形を伏せる。
    console.error(String(error instanceof Error ? error.message : error).replace(/postgres(?:ql)?:\/\/\S+/g, "<redacted>"));
    process.exit(2);
  },
);
