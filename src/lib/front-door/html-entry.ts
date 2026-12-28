// ============================================================
// HTML の先頭（1 つめのタグ）に置く、文字だけの入口と判定の口の場所（2026-12-28）。頁の見た目は変わらない。
// 書くのは住所だけで、読み手への指図は書かない。同じ住所はホームの Link ヘッダ・head の alternate・llms.txt にも在る。
// html のタグに置く理由: React は link と meta を script の後ろ（先頭から約 3,000 字）へ集めるので、先頭に残せる所がここしかない。
// 入口: HTML_ENTRY_ATTRIBUTES。
// ============================================================
import { SITE_URL } from "@/lib/site-url";
import { ENTRY_PATH } from "./paths";

export const HTML_ENTRY_ATTRIBUTES = {
  "data-text-version": `${SITE_URL}${ENTRY_PATH}`,
  "data-check-api": `${SITE_URL}/api/v1/check?url=`,
  "data-openapi": `${SITE_URL}/openapi-core.json`,
} as const;
