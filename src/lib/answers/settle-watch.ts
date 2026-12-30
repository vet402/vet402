// /blog/settle-watch-delivery の本文。Settle Watch の Ben McAlilly が全文を見て公開を了承した文（2026-12-29）なので、言い回しを変えない。
// 元の文のリンクは、posts.ts の sources（外の頁）と related（自サイト）に置いた。日付と件数は SETTLE_WATCH_SAMPLE から組む。
import { SETTLE_WATCH_SAMPLE as S } from "./samples";
import type { AnswerBlock } from "./types";

const count = (n: number) => n.toLocaleString("en-US");
/** 2026-12-30T… → December 30 */
const day = new Date(S.readAt).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

export const SETTLE_WATCH_BLOCKS: readonly AnswerBlock[] = [
  {
    kind: "p",
    text: "An x402 directory can check a seller's payment page for free. To learn whether content comes back after payment, someone has to pay. Settle Watch grades x402 sellers without paying them, and it shows vet402's paid purchases next to that grade.",
  },
  {
    kind: "p",
    text: "I run vet402, so I have an interest here. I suggested this data to Settle Watch first, in a public GitHub issue. I also suggested a count and the last delivery date in place of a rate. Ben McAlilly, who runs Settle Watch, decided how the record appears.",
  },
  { kind: "h2", text: "What the page shows" },
  {
    kind: "p",
    text: `Open the Settle Watch page for api.exa.ai. The endpoint table has a column named "Delivered (vet402, 30 days)". On ${day}, the \`/contents\` row read "delivered 1 of 1 paid call" and "last delivered ${S.lastDelivered}".`,
  },
  {
    kind: "ul",
    items: [
      "Its own column. The grade has a separate column, and the vet402 record is not part of it.",
      "Counts only. There is no delivery percentage.",
      "A date. The last delivery is shown whenever there was one.",
      "A link. Each entry opens the vet402 record behind it.",
      "A caution. The note below the table says a call or two proves little, and that a seller who recognizes vet402's wallets could treat it differently.",
    ],
  },
  { kind: "p", text: "The code that reads the feed is public to read. The README grants no license to copy it." },
  { kind: "h2", text: "Why this form works" },
  {
    kind: "p",
    text: `Most listings have very few paid calls. When I read the feed on ${day}, ${count(S.oneAttemptRows)} of its ${count(S.feedRows)} rows had one paid attempt in 30 days. A rate would turn one good call into 100%. "1 of 1" with a date tells the reader how much evidence there is.`,
  },
  {
    kind: "p",
    text: "Keeping it outside the grade also lets a reader see which facts Settle Watch checked and which came from vet402.",
  },
  {
    kind: "p",
    text: `On ${day}, I also compared the payout addresses that sellers publish in DNS or in a file on their site, as listed by Settle Watch, with the addresses vet402 paid. In the last 30 days vet402 had a delivery at ${S.matchedHosts} of the hosts that publish an address. At each one, the newest delivered purchase went to an address the seller publishes. A matching address does not show that the content was right.`,
  },
  { kind: "h2", text: "Do the same on your list" },
  { kind: "p", text: "The feed is JSON and needs no API key:" },
  { kind: "code", lang: "bash", label: "Read the delivery feed", code: "curl -sL 'https://vet402.com/api/v1/delivery/sellers.json'" },
  {
    kind: "ol",
    items: [
      "Read every page. Pass `next_cursor` back as `?cursor=` until it is null.",
      "Match `url` to the URL on your list.",
      "A URL can have several rows, one per method and chain. Add their counts, and take the date and the link from the row with the newest delivery. If none delivered, use the link from any of them.",
      "Show the counts, the date and the link. Leave the space empty when there is no row.",
      "Credit vet402. The data is under CC BY 4.0.",
    ],
  },
  {
    kind: "table",
    label: "Fields to read from the feed",
    head: ["Field", "Use"],
    rows: [
      ["`paid_attempts_30d`", "Purchase attempts vet402 signed"],
      ["`delivered_30d`", "Paid calls where content came back"],
      ["`settled_not_delivered_30d`", "Payment settled and vet402 counted the call as not delivered"],
      ["`last_delivered_at_30d`", "Time of the latest delivery"],
      ["`record_url`", "Public record to link"],
    ],
  },
  { kind: "h2", text: "Three things to tell your readers" },
  {
    kind: "ul",
    items: [
      "Attempts can exceed the two result counts added together. The rest include calls where no money moved and calls where vet402 could not judge the result, so don't show them as failed deliveries.",
      "Most purchases come from listed wallets with a fixed User-Agent, so a seller can recognize them. A small share comes from wallets that are unlisted while in use. The methodology explains this limit.",
      '"Delivered" means content came back. It does not say the content was right.',
    ],
  },
  {
    kind: "p",
    text: "Settle Watch reads the feed about once a day. If a read fails, it keeps the last good copy for up to three days, then shows nothing. A similar limit on your list keeps an old record from looking current.",
  },
  { kind: "p", text: "Sen, vet402" },
];
