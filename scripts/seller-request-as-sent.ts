// 売り手が頼んだ測り直しの購入で vet402 が送った有料の要求（クエリ込みの URL・支払い以外のヘッダー）を、
// 売り手へそのまま貼れる英語の文で標準出力に出す（2026-12-09）。売り手には何も送らない。
// 記録は購入の時にランナーが raw_response_meta.sellerRequestAsSent に残したもの（src/lib/observatory/seller-request-as-sent.ts）。
// 2026-12-09 より前の行は記録が無いので、組み立て直しの scripts/request-as-sent.ts を使う。
//
// 使い方:
//   npx tsx scripts/seller-request-as-sent.ts <purchase_id> [--json] [--db-url-file <path>]
//   接続先は --db-url-file のファイルの DATABASE_URL= 行、無ければ環境変数 DATABASE_URL。
//   本番を読むときは docs/operations/request-as-sent.md と同じく ./node_modules/.bin/tsx と --db-url-file を使う。
// 読むだけ: 読み取り専用のトランザクションの中で読み、読み取り専用でなければ止まる。
// 終了コード: 0 = 出した、1 = 断った（記録なし・盲検・売り手の申し込みでない・行なし）、2 = 使い方・接続の誤り。
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { clientDefaultHeaders } from "@/lib/observatory/request-as-sent";
import { formatSellerRequestAsSent } from "@/lib/observatory/seller-request-as-sent";
import { resolveSellerRetestUrl, SELLER_RETEST_REQUESTS } from "@/lib/observatory/seller-retest-requests";

const args = process.argv.slice(2);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function flag(name: string): string | null {
  const i = args.indexOf(name);
  const value = i >= 0 ? args[i + 1] : undefined;
  return value && !value.startsWith("--") ? value : null;
}

function usage(msg: string): never {
  console.error(msg);
  console.error("usage: tsx scripts/seller-request-as-sent.ts <purchase_id> [--json] [--db-url-file <path>]");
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
  tx_hash: string | null;
  payer: string | null;
  blind: boolean;
  seller_request_id: string | null;
  request_user_agent_kind: string | null;
  as_sent: unknown;
  resource_url: string;
  method: string | null;
};

async function main(): Promise<number> {
  const id = args.find((a) => !a.startsWith("--") && UUID_RE.test(a));
  if (!id) usage("purchase_id (uuid) is required");
  const sql = postgres(databaseUrl(), { max: 1, connection: { default_transaction_read_only: "on" } as Record<string, string> });
  try {
    const rows = await sql.begin("read only", async (tx) => {
      const ro = await tx<{ transaction_read_only: string }[]>`SHOW transaction_read_only`;
      if (ro[0]?.transaction_read_only !== "on") throw new Error("refusing: the transaction is not read-only");
      // 読む列を絞る: raw_response_meta は要るキーだけ。payment_payload・auth_nonce・challenge_402 は読まない。
      return tx<Row[]>`
        SELECT pu.id, pu.attempted_at, pu.status, pu.network, pu.tx_hash, pu.payer,
               (pu.blind_until IS NOT NULL OR pu.blind_salt IS NOT NULL) AS blind,
               pu.raw_response_meta->>'sellerRequestId' AS seller_request_id,
               pu.raw_response_meta->>'requestUserAgentKind' AS request_user_agent_kind,
               pu.raw_response_meta->'sellerRequestAsSent' AS as_sent,
               e.resource_url, e.method
        FROM x402_l1_purchases pu
        JOIN x402_endpoints e ON e.id = pu.endpoint_id
        WHERE pu.id = ${id}
      `;
    });
    const r = rows[0];
    if (!r) {
      console.error(JSON.stringify({ purchaseId: id, refused: true, reason: "purchase_not_found" }));
      return 1;
    }
    const request = r.seller_request_id ? (SELLER_RETEST_REQUESTS.find((q) => q.id === r.seller_request_id) ?? null) : null;
    const listedUrl = request && r.payer && /^0x[0-9a-f]{40}$/i.test(r.payer) ? resolveSellerRetestUrl(request.url, r.payer) : r.resource_url;
    const result = formatSellerRequestAsSent(
      {
        purchaseId: r.id,
        attemptedAt: new Date(r.attempted_at),
        status: r.status,
        network: r.network,
        txHash: r.tx_hash,
        blind: r.blind,
        sellerRequestId: r.seller_request_id,
        userAgentKind: r.request_user_agent_kind,
        record: r.as_sent,
      },
      { request, listedUrl, listedMethod: request?.method ?? r.method },
      (u, body) => clientDefaultHeaders(u, body),
    );
    if (!result.ok) {
      console.error(JSON.stringify({ purchaseId: id, refused: true, reason: result.reason, detail: result.detail }));
      return 1;
    }
    if (args.includes("--json")) console.log(JSON.stringify({ purchaseId: id, text: result.text }, null, 2));
    else console.log(result.text);
    return 0;
  } finally {
    await sql.end();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(String(error instanceof Error ? error.message : error).replace(/postgres(?:ql)?:\/\/\S+/g, "<redacted>"));
    process.exit(2);
  },
);
