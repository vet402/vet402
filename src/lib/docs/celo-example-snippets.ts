import { siteApiV1Base } from "@/lib/docs/signup-first-call";

export const CELO_EXAMPLE_NETWORK = "eip155:42220" as const;

export type CeloPublicExample = {
  observatoryId: string;
  url: string;
  method: string;
  network: typeof CELO_EXAMPLE_NETWORK;
};

export function celoExampleDecisionUrl(origin: string, example: Pick<CeloPublicExample, "url" | "method">): string {
  const method = (example.method || "GET").toUpperCase();
  return `${siteApiV1Base(origin)}/decision?url=${encodeURIComponent(example.url).replace(/'/g, "%27")}&method=${encodeURIComponent(method)}&network=${encodeURIComponent(CELO_EXAMPLE_NETWORK)}`;
}

export function celoExampleDecisionCurl(apiKey: string, origin: string, example: Pick<CeloPublicExample, "url" | "method">): string {
  return `curl -H "Authorization: Bearer ${apiKey}" '${celoExampleDecisionUrl(origin, example)}'`;
}

export function connectCeloDecisionCurl(example: Pick<CeloPublicExample, "url" | "method">): string {
  const target = celoExampleDecisionUrl("https://vet402.com", example);
  return [`curl -sL -H "Authorization: Bearer $VET402_API_KEY" \\`, `  '${target}'`].join("\n");
}