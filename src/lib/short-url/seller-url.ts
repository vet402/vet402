// 売り手の住所を文字の答えに載せる時の関門。住所は売り手が選んだ文字なので、
// 印字できる ASCII の https だけを、改行も空白も無い 1 語として出す。指示めいた語の並びと長すぎる物は出さない。
import { hasInstructionText } from "@/lib/find/seller-text";

const MAX_CHARS = 300;

export function shownSellerUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let href: string;
  let words: string;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "") return null;
    href = u.href;
    words = decodeURIComponent(href).replace(/[^\p{L}\p{N}]+/gu, " ");
  } catch {
    return null;
  }
  if (href.length > MAX_CHARS || !/^[\x21-\x7e]+$/.test(href) || hasInstructionText(words)) return null;
  return href;
}
