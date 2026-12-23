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

/** 承認フローが扱うチェーン（ブラウザは Base USDC の EIP-3009 のみ）。 */
export const APPROVAL_NETWORK = BASE_CAIP2;

export const APPROVE_PAGE_BASE = "https://vet402.com/approve";