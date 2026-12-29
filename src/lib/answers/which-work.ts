// ============================================================
// /blog/which-x402-apis-actually-work の本文。数字は全部 TrackRecord（readTrackRecord。/track-record と同じ読み）から組む。
// 入口: whichWorkBlocks、whichWorkDescription。record が null（読めなかった）なら、測った数字を 1 つも出さない。
// 文は、数がどちらへ動いても合う書き方にする（「一番大きい」「多くは」などの比べる語を使わない）。
// ============================================================
import { pctText as pct, type TrackRecord, type TrackRecordGroup } from "@/lib/observatory/track-record";
import { TRACK_RECORD_UNREAD } from "@/lib/observatory/track-record-copy";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";
import { CHECK_SAMPLE_CURL } from "./before-paying";
import { SELLER_SAMPLE as S } from "./samples";
import { utcText, type AnswerBlock } from "./types";

const fmt = (n: number) => n.toLocaleString("en-US");
const inBrackets = (n: number | null) => (n === null ? "" : ` (${pct(n)})`);
const times = (g: TrackRecordGroup) => `${fmt(g.contentCameBack)} of ${fmt(g.paymentsSent)} times${inBrackets(g.contentCameBackPct)}`;
/** 前回の結果ごとの文。件数が 0 の組の句は出さない（「0 of 0 times」と書かない）。 */
const repeatText = (r: TrackRecord) => {
  if (r.afterContentCameBack.paymentsSent === 0) return "";
  const miss = r.afterNoContent.paymentsSent === 0 ? "" : `, and after a miss ${times(r.afterNoContent)}`;
  return `Where its previous payment to the same URL had brought content back, the next one did ${times(r.afterContentCameBack)}${miss}. `;
};
const groupsOf = (r: TrackRecord) => [r.afterContentCameBack, r.afterNoContent, r.noPreviousPayment];

const LOOKUP = "To see the record of one URL before you pay, put `https://vet402.com/` in front of it and open that. It needs no key. For a URL with a `?` or a second `//`, call `GET https://vet402.com/api/v1/check?url=<the URL, encoded>`.";
const URL_FIRST = "Check the record of the exact URL, because it differs from one URL to the next.";

/** 検索に出す説明。読めた時だけ率を入れる。 */
export function whichWorkDescription(r: TrackRecord | null): string | null {
  if (!r) return null;
  const [after, miss, first] = groupsOf(r).map((g) => g.contentCameBackPct);
  if (after === null || miss === null || first === null) return null;
  return `vet402 paid x402 URLs itself. Content came back on ${pct(first)} of first payments, ${pct(after)} after a delivery and ${pct(miss)} after a miss. ${r.windowDays} days to ${r.retrievedAt.slice(0, 10)}.`;
}

/** 数字の節。読めた時だけ出す。 */
function measured(r: TrackRecord): AnswerBlock[] {
  const groups = groupsOf(r);
  const [after, miss, first] = groups;
  const sum = (f: (g: TrackRecordGroup) => number) => groups.reduce((n, g) => n + f(g), 0);
  const sent = sum((g) => g.paymentsSent);
  const back = sum((g) => g.contentCameBack);
  const row = (name: string, g: TrackRecordGroup) => [
    name,
    fmt(g.paymentsSent),
    fmt(g.contentCameBack),
    pct(g.contentCameBackPct),
    pct(g.onePerSellerHost.meanContentCameBackPct),
  ];
  const gap =
    after.medianDaysSincePrevious === null || miss.medianDaysSincePrevious === null
      ? []
      : [
          {
            kind: "p" as const,
            text: `The median gap between the two payments was ${after.medianDaysSincePrevious.toFixed(1)} days in the first row and ${miss.medianDaysSincePrevious.toFixed(1)} days in the second. I have not split the shares by age, so check the date of the last purchase as well as its result.`,
          },
        ];
  return [
    { kind: "h2", text: "Does a past delivery predict the next one?" },
    {
      kind: "table",
      label: "Next payment by the result of the previous one",
      head: ["Previous payment", "Payments sent", "Content came back", "Share", "Average per host"],
      rows: [row("Content came back", after), row("No content", miss), row("No earlier payment", first)],
      numeric: true,
    },
    {
      kind: "p",
      text: `The last column gives each host one vote, which limits the weight of a host with many URLs.${miss.paymentsSent === 0 ? "" : ` The ${fmt(miss.paymentsSent)} payments in the middle row went to ${fmt(miss.onePerSellerHost.count)} hosts.`}`,
    },
    ...gap,
    { kind: "h2", text: "What happened to the rest?" },
    { kind: "p", text: `Of ${fmt(sent)} payments sent, ${fmt(back)} brought content back. The other ${fmt(sent - back)}:` },
    {
      kind: "table",
      label: "Payments that brought no content back",
      head: ["What vet402 saw", "Payments"],
      rows: [
        ["No settled payment on record", fmt(sum((g) => g.noSettledPaymentFound))],
        ["HTTP 4xx after the payment settled", fmt(sum((g) => g.settledNotJudged.http4xx))],
        ["Result not seen by vet402", fmt(sum((g) => g.settledNotJudged.resultNotSeen))],
        ["Settled, then a 5xx, another non-4xx error or an empty answer", fmt(sum((g) => g.settledNotDelivered))],
      ],
      numeric: true,
    },
    {
      kind: "p",
      text: "The first row does not prove that no money moved. vet402 has not finished a direct chain read for some of those payments. If your own call ends that way, check the chain before you sign again: https://vet402.com/errors",
    },
    {
      kind: "p",
      text: "A 4xx can come from the way vet402 formed the request. Read the input schema in the 402 before you pay.",
    },
  ];
}

const REPRINT = `import json, urllib.request

req = urllib.request.Request("https://vet402.com/api/v1/track-record", headers={"user-agent": "track-record-reader"})
d = json.load(urllib.request.urlopen(req, timeout=30))
rows = [d[k] for k in ("afterContentCameBack", "afterNoContent", "noPreviousPayment")]
print(d["retrievedAt"], "payments sent:", sum(r["paymentsSent"] for r in rows))
for name, r in zip(("content came back", "no content", "no earlier payment"), rows):
    print(name, r["contentCameBack"], "of", r["paymentsSent"], r["contentCameBackPct"],
        "per host", r["onePerSellerHost"]["meanContentCameBackPct"], "hosts", r["onePerSellerHost"]["count"])
print("content came back, total:", sum(r["contentCameBack"] for r in rows))
print("no settled payment found:", sum(r["noSettledPaymentFound"] for r in rows))
print("4xx after settlement:", sum(r["settledNotJudged"]["http4xx"] for r in rows))
print("result not seen:", sum(r["settledNotJudged"]["resultNotSeen"] for r in rows))
print("settled and not delivered:", sum(r["settledNotDelivered"] for r in rows))`;

export function whichWorkBlocks(r: TrackRecord | null): AnswerBlock[] {
  const unconfirmed = r ? groupsOf(r).reduce((n, g) => n + g.contentCameBackPaymentNotConfirmed, 0) : 0;
  const first = r?.noPreviousPayment;
  return [
    {
      kind: "p",
      text:
        r && first && first.paymentsSent > 0
          ? `${URL_FIRST} Across x402 URLs, content came back for ${fmt(first.contentCameBack)} of the ${fmt(first.paymentsSent)} first payments${inBrackets(first.contentCameBackPct)} that vet402 sent in the ${r.windowDays} days to ${r.retrievedAt.slice(0, 10)}. ${repeatText(r)}${LOOKUP}`
          : `${URL_FIRST} ${LOOKUP}`,
    },
    {
      kind: "p",
      text: `I build vet402. It pays x402 sellers with its own money and publishes what came back. ${
        r
          ? `The numbers here were read on ${utcText(r.retrievedAt)} and cover payments sent since ${r.since.slice(0, 10)}.`
          : `${TRACK_RECORD_UNREAD} Open this page again in a few minutes, or read https://vet402.com/track-record`
      }`,
    },
    { kind: "h2", text: "Read the current numbers" },
    { kind: "code", lang: "bash", label: "Read the current numbers", code: "curl -sL https://vet402.com/track-record.md | sed -n 3p" },
    {
      kind: "p",
      text: "They move with new purchases, so cite the time you read them. The JSON is at https://vet402.com/api/v1/track-record under CC BY 4.0.",
    },
    ...(r ? measured(r) : []),
    { kind: "h2", text: "Using this in an agent" },
    { kind: "code", lang: "bash", label: "Check a URL with vet402", code: CHECK_SAMPLE_CURL },
    {
      kind: "ol",
      items: [
        "Read `recommendation`. `ALLOW` needs a delivery in the last 30 days, and `evidence_age` gives the date of the last one. Hold the payment on `WARN` and do not pay on `BLOCK`. An error in place of an answer means not checked.",
        "Compare the seller's 402 with `verified_terms`, which holds the payTo, network, asset and amount of the last purchase that delivered. If it says `ALLOW` and they match, pay under your own cap.",
        `If \`not_in_catalog\` is \`true\`, vet402 has no record of the URL${r ? ", and the shares above do not cover it" : ""}. Start small.`,
        "If `reason_codes` has `l1_latest_failed`, the latest counted attempt failed after an earlier delivery. Open `record_url` before you pay.",
      ],
    },
    {
      kind: "p",
      text: `The example URL answered \`${S.recommendation}\` on ${utcText(S.checkedAt)}, from a delivery on ${S.deliveredOn}. Without a newer delivery it becomes \`WARN\` after 30 days, so expect a different answer later.`,
    },
    {
      kind: "p",
      text: `The first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day are free. After that, a URL with a verdict gets a 402 with a price, and a client that pays 402s automatically will pay it. In an MCP client, add \`https://vet402.com/mcp\` and call \`check_x402_seller\`, which is outside that count.`,
    },
    { kind: "h2", text: "Print the numbers again" },
    { kind: "code", lang: "python", label: "Print the track record", code: REPRINT },
    { kind: "h2", text: "Limits" },
    {
      kind: "ul",
      items: [
        "vet402 picks which sellers to pay and when, so this is not a random sample. It does not show that one result causes the next.",
        '"Content came back" means a successful answer with a body. vet402 did not judge here whether the answer was right.',
        "A miss does not say whose side it was on.",
        ...(unconfirmed > 0 ? [`For ${fmt(unconfirmed)} of the answers with content, vet402 could not confirm the payment on chain.`] : []),
      ],
    },
    {
      kind: "p",
      text: "The counting rules are at https://vet402.com/track-record. If you sell over x402 and a row looks wrong, write to support@vet402.com.",
    },
    {
      kind: "p",
      text: `${r ? `Numbers read on ${utcText(r.retrievedAt)}. ` : ""}Example answer checked on ${utcText(S.checkedAt)}.`,
    },
  ];
}
