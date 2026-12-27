/** The text behind "Copy buy prompt" on a result that is ALLOW. The visitor pastes it into their own agent. */
export type BuyTarget = { url: string; method: string | null; maxUsd: string };

const MAX_URL_CHARS = 500;

/** Null when the URL is too long to hand over or carries something other than URL characters. */
export function buyPrompt({ url, method, maxUsd }: BuyTarget): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (u.protocol !== "https:" || u.username || u.password || u.href.length > MAX_URL_CHARS || /[\s"'`<>]/.test(u.href)) return null;
  const verb = method === "GET" || method === "POST" ? method : null;
  return `Buy from this API for me with vet402.

URL: ${u.href}
${verb ? `Method: ${verb}\n` : ""}Most I will pay: ${maxUsd} USDC on Base

1. You need the local vet402 MCP server. If you do not have its safe_pay tool, help me add it: ${CONNECT_URL}. I put my own key and spending limits in its settings myself. Never ask me to paste a key in chat.
2. Call diagnose_x402_url on the URL${verb ? ` with method ${verb}` : ""}. It pays nothing.${verb ? "" : " If GET shows no price, try POST."} Show me the price and who gets paid. If the API needs input, ask me for it.
3. Buy only after I say yes. Call safe_pay with the same URL${verb ? " and method" : " and the method that showed the price"}, maxUsd ${maxUsd}, and fallback "off". It pays only when vet402 says ALLOW.
4. Show me the answer, the price paid, and the transaction hash.`;
}

const CONNECT_URL = "https://vet402.com/#lp-connect";
