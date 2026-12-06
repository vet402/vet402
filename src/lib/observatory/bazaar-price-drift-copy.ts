// /x402/bazaar-price-drift の表題と説明（OG 画像と sitemap からも読むので、DB を読むモジュールと分けた・2026-12-06）。
// 公開の英語: we・em dash・セミコロンを使わない。主語は vet402。数字はここに書かない（頁が DB から読む）。

export const DRIFT_PATH = "/x402/bazaar-price-drift";
export const DRIFT_JSON_PATH = "/x402/bazaar-price-drift.json";

export const DRIFT_PAGE_TITLE = "CDP Bazaar listed price vs live x402 price";

export const DRIFT_PAGE_DESCRIPTION =
  "How many CDP Bazaar listings ask the listed price in their live HTTP 402, and how many ask more, ask less, or name another asset or network. Counted by vet402 from its latest unpaid check of each listing, with weekly figures.";

export const DRIFT_MEASUREMENT_TECHNIQUE =
  "For each active CDP Bazaar listing with a price, vet402 reads its latest L0 check (an unpaid request under vet402's own User-Agent) and compares the listed amount, asset and network with the payment options in the live 402. Amounts are compared directly as integers in the asset's base units. The L0 pass or fail word is not used.";
