// ============================================================
// 1 つの出品の記録を、短い文字（markdown）に直す純関数（2026-12-28・/observatory/e/<id>.md）。
// 判定の部分は /<売り手の URL> の短い答えと同じ文（src/lib/url-prefix/answer.ts）。この下に、出品の宣言と新しい購入の行を足す。
// 売り手が書いた文は出さない。出品の URL と網の名前は、markdown の印と空白を % の形にしてから 1 つの語として出す。
// 入口: renderRecordMarkdown。
// ============================================================
import { paymentChainLabel, receiptNetwork } from "@/lib/observatory/chains";
import { purchaseShownAsWithdrawn, withdrawnFromCatalogSentence, WITHDRAWN_FROM_CATALOG } from "@/lib/observatory/l0-verdict";
import { isPathTemplate } from "@/lib/observatory/path-template";
import type { EndpointDetail } from "@/lib/observatory/reader";
import { blockFixMarkdown, probeDetailShown, type BlockFix } from "@/lib/sellers/block-fix";
import { SITE_URL } from "@/lib/site-url";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";
import { declaredUsdcAmount } from "@/lib/verdict/card-data";
import { checkApiUrl, type CheckJson } from "@/lib/verdict/fetch-check";

export const RECORD_MD_PURCHASES = 8;
const LONGEST_VALUE = 300;

/** 1 つの語として出す。長すぎる値は出さない。 */
function oneWord(v: string | null): string {
  if (!v) return "not stated";
  if (v.length > LONGEST_VALUE) return "too long to show here, see the page";
  return v.replace(/[^A-Za-z0-9:/?&=._~%+,@$!-]/g, (c) => encodeURIComponent(c).replace(/[()*']/g, (x) => `%${x.charCodeAt(0).toString(16)}`));
}

const minute = (d: Date | null) => (d ? `${d.toISOString().slice(0, 16).replace("T", " ")} UTC` : "no time on record");

function verdictPart(detail: NonNullable<EndpointDetail>, check: CheckJson | null): string {
  const { endpoint } = detail;
  const asJson = checkApiUrl(endpoint.resourceUrl, { method: endpoint.method, endpoint: endpoint.id });
  if (isPathTemplate(endpoint.resourceUrl)) {
    return "NOT CHECKED. This listing is a URL pattern with a part to fill in. Put your value in, then check that full URL before you pay.";
  }
  if (!check) return `NOT CHECKED. vet402 could not read the verdict for this listing just now. Read it here before you pay: ${asJson}`;
  return urlPrefixAnswerText(check, endpoint.resourceUrl, false).trimEnd().replace(checkApiUrl(endpoint.resourceUrl), () => asJson);
}

export function renderRecordMarkdown(input: {
  detail: NonNullable<EndpointDetail>;
  check: CheckJson | null;
  /** purchases と同じ並びの「どちらの側か」。読めなければ null。 */
  sideWords: readonly (string | null)[];
  /** BLOCK を決めた理由ごとの、理由・鍵・直し方・外れる条件。 */
  blockFixes?: readonly BlockFix[];
}): string {
  const { detail, check, sideWords, blockFixes = [] } = input;
  const { endpoint, l1, purchases, probes } = detail;
  const page = `${SITE_URL}/observatory/e/${endpoint.id}`;
  const usdc = declaredUsdcAmount(endpoint.priceAmount, endpoint.network, endpoint.priceAsset);
  const probeDetail = detail.publishedVerdict === "fail" ? probeDetailShown(probes[0]?.reasonDetail) : null;
  const rows = purchases.slice(0, RECORD_MD_PURCHASES).map((p, i) => {
    const network = receiptNetwork(p.network, endpoint.network);
    const tx = p.txHash ?? p.gatewayBatchTx;
    const status = purchaseShownAsWithdrawn(endpoint.status, p.status) ? `${p.status} (${WITHDRAWN_FROM_CATALOG})` : p.status;
    return `- ${[
      minute(p.attemptedAt),
      status,
      p.httpStatusPaid === null ? "no HTTP answer" : `HTTP ${p.httpStatusPaid}`,
      network ? paymentChainLabel(network) : "chain not stated",
      p.amountUnits ? `${p.amountUnits} base units` : "amount not on record",
      tx ? `${p.txHash ? "tx" : "Circle Gateway batch tx"} ${oneWord(tx)}` : "no tx",
      ...(sideWords[i] ? [`side: ${sideWords[i]}`] : []),
    ].join(" | ")}`;
  });
  return `${[
    "# vet402 record of one x402 listing",
    `Listing: ${endpoint.method ?? "method not declared"} ${oneWord(endpoint.resourceUrl)}`,
    verdictPart(detail, check),
    ...(detail.publishedVerdict === "withdrawn" ? [withdrawnFromCatalogSentence()] : []),
    ...(endpoint.isOperatorEndpoint ? ["This is vet402's own endpoint. It is excluded from the network measurements, and vet402 does not buy from it."] : []),
    ...(blockFixes.length > 0 ? ["## If you run this URL: why BLOCK, and how to fix it", blockFixMarkdown(blockFixes)] : []),
    "## What the catalog declares",
    [
      `- Network: ${oneWord(endpoint.network)}`,
      `- Paid to: ${oneWord(endpoint.payTo)}`,
      `- Price: ${usdc ? `${usdc} USDC` : endpoint.priceAmount ? `${oneWord(endpoint.priceAmount)} base units` : "not stated"}`,
      `- Catalog status: ${endpoint.status}`,
      `- Last free probe: ${probes[0] ? `${detail.publishedVerdict}, ${minute(probes[0].probedAt)}${probeDetail ? `. ${probeDetail}` : ""}` : "none on record"}`,
      "The seller can change these terms. Compare them with the 402 you receive.",
    ].join("\n"),
    "## Paid calls vet402 made",
    l1.attempts === 0
      ? "None on record for this listing."
      : `${l1.settled} settled on chain of ${l1.attempts} paid attempts, and ${l1.delivered} of them delivered an answer. Full history, on the chains vet402 paid on.`,
    ...(rows.length > 0
      ? [
          `Newest ${rows.length}, one line for each purchase. "settled" means the money moved on chain. It does not say that an answer came, so read the HTTP status too.`,
          rows.join("\n"),
        ]
      : []),
    "## More",
    [
      `- The purchases as JSON: ${SITE_URL}/api/v1/observatory/endpoints/${endpoint.id}/purchases`,
      `- The page for people: ${page}`,
      `- How vet402 measures: ${SITE_URL}/observatory/methodology.md`,
    ].join("\n"),
  ].join("\n\n")}\n`;
}
