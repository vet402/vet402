import { BASE_CAIP2 } from "@/lib/observatory/x402-payer";

/** 依頼の寿命（MCP が返す承認ページの期限）。 */
export const APPROVAL_TTL_MS = 15 * 60 * 1000;

/** 承認済み payment header を DB に残す時間。その後 get は approved だが header は null。 */
export const APPROVAL_HEADER_TTL_MS = 10 * 60 * 1000;

/** 依頼ごとの金額上限（6 桁 USDC 単位）。これより大きい live 402 は依頼を作らない。 */
export const APPROVAL_MAX_AMOUNT_ATOMIC = "5000000";

/** 人が署名するときの validBefore は now からこの秒数以内（最大 10 分）。 */
export const APPROVAL_AUTH_VALID_BEFORE_SEC = 600;

/**
 * 署名の validAfter をサーバーの時刻からこの秒数だけ過去に置く（@x402/evm の v1 の公式クライアントと同じ now - 600）。
 * 今の時刻にすると、時計が進んだ端末の署名を USDC の契約と売り手が「まだ有効でない」と断る。
 */
export const APPROVAL_AUTH_VALID_AFTER_LEAD_SEC = 600;

/** 署名を受ける時に要る残り（秒）。AI が次に見に来るまで 30 秒、そこから売り手に払うまでの分を残す。 */
export const APPROVAL_SIGN_MIN_REMAINING_SEC = 120;

/** ヘッダを渡す時に要る残り（秒）。これより短いと、売り手が決済を終える前に切れるので渡さない。 */
export const APPROVAL_HANDOUT_MIN_REMAINING_SEC = 60;

/** 402 の accept を書かれたまま持つ時の上限（UTF-8 のバイト）。base64 にしても、多くのサーバーのヘッダの上限 8 KB に入る。 */
export const APPROVAL_ACCEPT_MAX_BYTES = 4_096;

/** 承認フローが扱うチェーン（ブラウザは Base USDC の EIP-3009 のみ）。 */
export const APPROVAL_NETWORK = BASE_CAIP2;

export const APPROVE_PAGE_BASE = "https://vet402.com/approve";