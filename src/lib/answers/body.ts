// ============================================================
// 記事の本文を slug から引く。HTML の頁と .md が同じ関数を使う。track-record を読むのは、要る記事だけ。
// 入口: readAnswerArticle。
// ============================================================
import { getTrackRecordCached } from "@/lib/observatory/cached-reads";
import { readDecoration } from "@/lib/public/records-read";
import { BEFORE_PAYING_BLOCKS } from "./before-paying";
import { HISTOR_BLOCKS } from "./histor";
import { PAID_NO_RESPONSE_BLOCKS } from "./paid-no-response";
import { BEFORE_PAYING_SLUG, HISTOR_SLUG, PAID_NO_RESPONSE_SLUG, SETTLE_WATCH_SLUG, WHICH_WORK_SLUG, X402_DOCTOR_SLUG } from "./posts";
import { SETTLE_WATCH_BLOCKS } from "./settle-watch";
import type { AnswerBlock } from "./types";
import { whichWorkBlocks, whichWorkDescription } from "./which-work";
import { X402_DOCTOR_BLOCKS } from "./x402-doctor";

export type AnswerArticle = {
  blocks: readonly AnswerBlock[];
  /** 数字の入った検索用の説明。無ければ記事の説明を使う。 */
  description: string | null;
  /** 台帳が読めず、数字の無い版になっている。 */
  unread: boolean;
};

export async function readAnswerArticle(slug: string): Promise<AnswerArticle | null> {
  if (slug === BEFORE_PAYING_SLUG) return { blocks: BEFORE_PAYING_BLOCKS, description: null, unread: false };
  if (slug === PAID_NO_RESPONSE_SLUG) return { blocks: PAID_NO_RESPONSE_BLOCKS, description: null, unread: false };
  if (slug === SETTLE_WATCH_SLUG) return { blocks: SETTLE_WATCH_BLOCKS, description: null, unread: false };
  if (slug === HISTOR_SLUG) return { blocks: HISTOR_BLOCKS, description: null, unread: false };
  if (slug === X402_DOCTOR_SLUG) return { blocks: X402_DOCTOR_BLOCKS, description: null, unread: false };
  if (slug !== WHICH_WORK_SLUG) return null;
  // 読めなくても、調べ方は出す（その時は数字を書かない）。
  const record = await readDecoration(() => getTrackRecordCached(), null);
  return { blocks: whichWorkBlocks(record), description: whichWorkDescription(record), unread: record === null };
}
