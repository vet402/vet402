// ============================================================
// 道具からの読み取りの見分け方（2026-12-28）。.md の双子がある頁を、道具には文字で、ほかの相手には今までどおり HTML で返す。
// 文字を返すのは次の 2 つがそろった時だけ:
//   1. User-Agent の先頭の名前が下の表の道具（curl・python・node など）か、「agent-http/1.0」のように agent を名乗る物
//   2. Accept が text/html を挙げず、何でもよい（無し・空・星印）か text/plain を受ける
// 知らない名前・空の名前は HTML。間違えた時に失う物が違う: カードの取得（X・Slack・Discord・Facebook など）と検索の巡回は
// 星印の Accept で来る物があり、HTML を失うとリンクの絵と検索の文が消える。道具が HTML を受け取っても、長いだけで読める。
// 表に入れない道具: undici（link-preview-js の既定の名前）・got・node-fetch・http.rb・okhttp・Apache-HttpClient・Java。リンクの絵を作る側の既定の名前として使われる。
// 入口: isToolUserAgent、isToolRead、acceptsAnyText。
// ============================================================

/** 先頭の製品名（/ の前）。小文字で比べる。 */
const TOOL_PRODUCTS: ReadonlySet<string> = new Set([
  "curl", "wget", "python-requests", "python-httpx", "httpx", "python-urllib", "python-urllib3", "python", "aiohttp", "httpie", "xh",
  "node", "axios", "go-http-client", "deno", "bun", "modelcontextprotocol",
]);

/** agent を 1 つの語として名乗る物（agent-http、my-agent、research_agent）。externalagent のような続き書きは入らない。 */
const AGENT_NAME = /^(?:[a-z0-9]+[-_])*agents?(?:[-_][a-z0-9]+)*$/;

/** 道具の名前で始まっても、巡回・カードの取得・ブラウザを名乗る語が在れば HTML。 */
const PAGE_READER_WORDS = /bot|crawl|spider|slurp|preview|unfurl|embed|external|scrap|facebook|mozilla|archiv/i;

export function isToolUserAgent(userAgent: string | null): boolean {
  const ua = (userAgent ?? "").trim();
  if (ua === "" || PAGE_READER_WORDS.test(ua)) return false;
  const product = ua.split(/[\s/(;]/, 1)[0]!.toLowerCase();
  return TOOL_PRODUCTS.has(product) || AGENT_NAME.test(product);
}

/** HTML を挙げず、何でもよいか text/plain を受ける時だけ true。q=0 は「要らない」。 */
export function acceptsAnyText(accept: string | null): boolean {
  if (accept === null || accept.trim() === "") return true;
  const wanted = accept
    .toLowerCase()
    .split(",")
    .map((part) => part.split(";").map((s) => s.trim()))
    .filter(([, ...params]) => !params.some((p) => /^q=0(?:\.0*)?$/.test(p)))
    .map(([type]) => type);
  if (wanted.some((t) => t === "text/html" || t === "application/xhtml+xml")) return false;
  return wanted.includes("*/*") || wanted.includes("text/plain");
}

export function isToolRead(headers: Pick<Headers, "get">): boolean {
  return isToolUserAgent(headers.get("user-agent")) && acceptsAnyText(headers.get("accept"));
}
