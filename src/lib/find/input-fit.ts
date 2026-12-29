// 頼んだ物を入力に取れると、掲載の文から読めるか（2026-12-30）。取れると読めない行を消さずに後ろへ下げ、そう言う。
// 入口: takesAskedInput、fitInputFirst、inputNote。用途に合うか（listingFit）と判定（ALLOW/WARN/BLOCK）は変えない。
import type { FindListing } from "@/lib/find/reads";
import { jobOf } from "@/lib/find/terms";

type AskedInput = { use: string; asks: RegExp; takes: RegExp; name: string };

/** 用途の中で入力の種類が分かれる物だけ。asks は頼んだ文の語、takes は掲載の道と説明の語。 */
const ASKED_INPUTS: readonly AskedInput[] = [
  { use: "sanctions", asks: /\b(?:wallets?|address(?:es)?|0x[0-9a-f]{40})\b/i, takes: /\b(?:wallets?|address(?:es)?)\b/i, name: "a wallet address" },
  {
    use: "transcription",
    asks: /\b(?:audio|mp3|wav|m4a|ogg|files?|podcasts?|recordings?|voicemails?|voice|whisper)\b/i,
    takes: /\b(?:audio|mp3|wav|m4a|podcasts?|recordings?|voicemails?|media (?:file|link|url)|raw bytes)\b/i,
    name: "an audio file",
  },
];

function askedInput(q: string): AskedInput | null {
  const uses = new Set(jobOf(q).uses.map((u) => u.key));
  return ASKED_INPUTS.find((i) => uses.has(i.use) && i.asks.test(q.replace(/[_-]/g, " "))) ?? null;
}

type Shown = Pick<FindListing, "url" | "description">;
const textOf = (s: Shown): string => `${URL.canParse(s.url) ? new URL(s.url).pathname.replace(/[^A-Za-z0-9]+/g, " ") : ""} ${s.description ?? ""}`;

export function takesAskedInput(q: string, s: Shown): boolean {
  const asked = askedInput(q);
  return asked === null || asked.takes.test(textOf(s));
}

/** 順位の中の並びは保ち、頼んだ入力を取ると読めない行を後ろへ。 */
export function fitInputFirst<T extends Shown>(q: string | null, rows: readonly T[]): T[] {
  const asked = q === null ? null : askedInput(q);
  if (asked === null) return [...rows];
  const takes = (s: T) => asked.takes.test(textOf(s));
  return [...rows.filter(takes), ...rows.filter((s) => !takes(s))];
}

export function inputNote(q: string, s: Shown): string | null {
  const asked = askedInput(q);
  return asked === null || asked.takes.test(textOf(s)) ? null : `This listing's text does not say that it takes ${asked.name}. Read call_with and seller_description before you pick it.`;
}

/** 値段が入力で変わると、売り手の説明が言っているか。402 の額が正しい値段。 */
const PRICE_VARIES =
  /\bpric(?:e|ed|ing) (?:from|depends|varies|scales|is resolved|per|by)\b|\b(?:dynamic|variable|usage.based) pric|\bper (?:started )?(?:minute|second|page|token|character|word|row|1k|km)\b|\d\s*\/\s*min\b/i;
export const PRICE_NOTE = "The seller's text says the price changes with the input. The amount in the live 402 is the price.";
export const priceNote = (s: Pick<FindListing, "description">): { price_note?: string } => (PRICE_VARIES.test(s.description ?? "") ? { price_note: PRICE_NOTE } : {});
