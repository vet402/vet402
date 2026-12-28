// ============================================================
// 402 を vet402 に比べさせる、そのまま打てる 1 本（POST /api/v1/check/presign）。check の summary.next・presign の 400・docs が同じ文を使う。
// 入口: presignCall、PRESIGN_CALL_HOW。
// URL は呼び手の文字なので、短い URL の答えと同じ関門（shownSellerUrl）を通し、鍵に見える名前があれば写さない。
// シェルに貼る 1 本なので、値は単一引用符の中の JSON に入れ、URL の中の ' は %27、" は %22、` は %60 にする。
// ============================================================
import { SITE_URL } from "@/lib/site-url";
import { shownSellerUrl } from "@/lib/short-url/seller-url";

const YOUR_URL = "<the URL you will pay>";
const CHALLENGE = "<PAYMENT-REQUIRED header value>";
const KEY_NAME = /key|token|secret|pass|auth|sig|cred|session|jwt/i;
const KEY_VALUE = /\b(?:[srp]k[_-]|gh[pousr]_|AKIA|eyJ)[\w-]{8,}/;

/** 1 本に書いてよい URL。書けない時は、呼び手が入れる印。 */
function urlFor(raw: string | null | undefined): string {
  const shown = shownSellerUrl(raw);
  if (!shown || KEY_VALUE.test(shown)) return YOUR_URL;
  for (const name of new URL(shown).searchParams.keys()) if (KEY_NAME.test(name)) return YOUR_URL;
  return shown.replace(/'/g, "%27").replace(/"/g, "%22").replace(/`/g, "%60");
}

/**
 * asked は呼び手が網を名指しした時の印で、presign も同じ網の掲載を見るように ?network= を付ける。本文の selected_network は判定に使われないので書かない。
 */
export function presignCall(q: { url?: string | null; method?: string | null; network?: string | null; asked?: boolean }): string {
  const method = q.method && /^[A-Z]{1,10}$/.test(q.method) ? q.method : null;
  const network = q.network && /^[\w:.-]{1,128}$/.test(q.network) ? q.network : null;
  const body = JSON.stringify({ url: urlFor(q.url), ...(method ? { method } : {}), challenge: CHALLENGE });
  const to = `${SITE_URL}/api/v1/check/presign`;
  return `curl -sL -X POST ${q.asked && network ? `'${to}?network=${encodeURIComponent(network)}'` : to} -H 'Content-Type: application/json' -d '${body}'`;
}

/** challenge に入れる物。402 の本文の JSON は、売り手の文の ' でシェルの引用が切れるので、そのままでは入れさせず、base64 にさせる（decodeHeaderChallenge は見出しの値と同じに読む）。 */
export const PRESIGN_CALL_HOW =
  "challenge is the PAYMENT-REQUIRED header value of that 402. If that value holds a ', stop: it ends the shell quote. With no such header, send the 402 body as base64.";
