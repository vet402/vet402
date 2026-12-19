import { isCapabilityTagV1, type CapabilityTagV1 } from "@/lib/discovery/capability-tags";

/** Deterministic tag hints from URL path and seller description (no free-text in MCP filters). */
export function inferCapabilityTags(url: string, description: string | null): CapabilityTagV1[] {
  const text = `${url} ${description ?? ""}`.toLowerCase();
  const out = new Set<CapabilityTagV1>();
  const hit = (tag: CapabilityTagV1, ...needles: string[]) => {
    const path = (() => {
      try {
        return new URL(url).pathname.toLowerCase();
      } catch {
        return "";
      }
    })();
    for (const n of needles) {
      const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const wordRe = new RegExp(`\\b${esc}\\b`, "i");
      if (wordRe.test(path) || wordRe.test(text)) {
        out.add(tag);
        break;
      }
    }
  };
  hit("weather", "weather", "forecast", "meteorolog");
  hit("web-search", "search", "serp", "exa.ai", "/query", "web search");
  hit("market-data", "stock", "equity", "forex", "market data", "ticker");
  hit("crypto-price", "crypto", "token price", "coingecko", "coin price", "defi price");
  hit("news-feed", "headline", "rss", "news-feed", "news feed");
  hit("llm-inference", "completion", "llm", "inference", "gpt", "claude", "chat/completions");
  hit("embedding", "embed", "embedding");
  hit("image-gen", "dall", "diffusion", "image-gen", "image-generation");
  hit("audio-tts", "tts", "text-to-speech", "speech synthesis");
  hit("code-exec", "sandbox", "code exec", "code-exec", "runner");
  hit("doc-parse", "ocr", "pdf", "document parse", "doc-parse");
  hit("translation", "translate", "translation");
  hit("kyc-verify", "kyc", "identity verify", "aml");
  hit("onchain-analytics", "onchain", "on-chain", "blockchain analytic", "whale");
  hit("social-data", "twitter", "x.com", "instagram", "tiktok", "social");
  hit("storage", "upload", "storage", "blob", "s3", "ipfs pin");
  return [...out].filter(isCapabilityTagV1);
}

/** Listing tags are the registered vocabulary only. Unknown tokens are dropped. */
export function registeredCapabilityTags(url: string, description: string | null): CapabilityTagV1[] {
  return inferCapabilityTags(url, description).filter(isCapabilityTagV1);
}

export function listingMatchesCapabilityTags(
  url: string,
  description: string | null,
  required: readonly CapabilityTagV1[],
): boolean {
  if (required.length === 0) return true;
  const have = new Set(registeredCapabilityTags(url, description));
  return required.every((t) => have.has(t));
}
