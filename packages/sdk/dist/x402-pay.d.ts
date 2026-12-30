/**
 * x402 `exact` settlement — attach the EIP-3009 signature and **re-send the original request to
 * the seller**. (English header for judges. The Japanese block below is the same content in our
 * working language.)
 *
 * **The buyer does not call the facilitator. The seller settles** (through whichever facilitator
 * the seller uses). All the buyer does is re-send with a signature header and read the receipt
 * off the response headers. Two primary sources, both first-hand:
 *   - coinbase/x402 `specs/transports-v2/http.md` (retrieved 2026-08-14) — v2 uses
 *     PAYMENT-REQUIRED / PAYMENT-SIGNATURE / PAYMENT-RESPONSE, v1 uses X-PAYMENT and
 *     X-PAYMENT-RESPONSE. Every one of them rides a single HTTP round trip with the seller.
 *   - our own production code, `src/lib/observatory/l1-runner.ts` L977-1045 and
 *     `src/lib/observatory/x402-payer.ts` — L1 has been paying for real in exactly this shape
 *     since before 2026-09-04.
 * Before 2026-09-05 this file called `https://x402.org/facilitator/settle` from the buyer. Left
 * that way, the 09-08 payment to The Graph would have moved no money and recorded no reason.
 *
 * **This file is dynamically imported only from the ALLOW branch of `payOrRefuse`** (layer 3 of
 * the four-layer proof in WINDOW_PLAN §4). On a refuse the module is never even evaluated, so
 * the guarantee is structural: not "the signer was not called" but "the signer **cannot be
 * reached**". Going back to a static import erases it, and
 * `test/no-static-payment-import.test.mjs` walks dist's static module graph and turns red.
 */
/**
 * x402 `exact` の支払い実行——EIP-3009 の署名を載せて、**元のリクエストを売り手へ再送する**。
 *
 * **買い手は facilitator を呼ばない。決済するのは売り手**（が使う facilitator）であり、
 * 買い手がすることは「署名ヘッダを付けて再送し、応答ヘッダのレシートを読む」だけ。
 * 根拠は2つ、どちらも一次:
 *   - coinbase/x402 `specs/transports-v2/http.md`（2026-08-14 取得）——v2 は
 *     PAYMENT-REQUIRED / PAYMENT-SIGNATURE / PAYMENT-RESPONSE、v1 は X-PAYMENT /
 *     X-PAYMENT-RESPONSE。どれも売り手との1本の HTTP 往復に載る
 *   - 本番の実装 `src/lib/observatory/l1-runner.ts` L977-1045 と
 *     `src/lib/observatory/x402-payer.ts`——L1 は実際にこの形で 09-04 までに実支払いをしている
 * 2026-09-05 以前のこのファイルは `https://x402.org/facilitator/settle` を買い手から
 * 叩いていた。その形のまま 09-08 に The Graph へ払えば、金は動かず理由も残らなかった。
 *
 * **このファイルは `payOrRefuse` の ALLOW ブランチからしか動的 import されない**
 * （WINDOW_PLAN §4「呼べないことの4層証明」の第3層）。拒否経路ではモジュールの評価すら
 * 起きないので、「signer を呼ばなかった」ではなく「signer に**到達できない**」を構造で言える。
 * static import に戻すと、この保証は消える——`test/no-static-payment-import.test.mjs` が
 * dist の静的モジュールグラフを辿って、それを赤で知らせる。
 */
import { type ChainProfile } from "./chain-profile.js";
import { type SellerRequestBody } from "./seller-request.js";
/** Base メインネットの CAIP-2。値は `chain-profile.ts` の `base` の行（2026-09-26 に移した・値は同じ）。 */
export declare const BASE_CAIP2: "eip155:8453";
/**
 * Base 正規 USDC の EIP-712 ドメイン。**売り手からは取らない**（本番 2026-08-22 監査）。
 * 2026-08-22 に一次確認済み（https://mainnet.base.org への eth_call・0x8335…2913）:
 *   name() 0x06fdde03 → "USD Coin" / version() 0x54fd4d50 → "2"
 *
 * 誤ったドメインで署名しても資金は不正な宛先へは動かない（検証に落ちるだけ）。
 * それでも売り手に選ばせてはいけないのは、**署名は無料ではない**からで、
 * 決済され得ない認可を掴まされると予算と署名だけが焼ける。
 */
export declare const BASE_USDC_EIP712_NAME: "USD Coin";
export declare const BASE_USDC_EIP712_VERSION: "2";
/**
 * accept の `extra` が正規ドメインと矛盾していないか。未提示は可（ピン留め値を使う）。
 * 提示されていて値が違うなら拒否——`payOrRefuse` の金銭ゲートが署名の前に落とす。
 * 正規の値は profile の行から引く。**省略は `base`**（今までの挙動）。
 */
export declare function hasCanonicalUsdcDomain(extra: X402Accept["extra"] | undefined, profile?: ChainProfile): boolean;
/** 402 チャレンジの `accepts[]` 1件（x402 v1/v2 / scheme `exact`）。 */
export type X402Accept = {
    scheme: string;
    /** CAIP-2 に正規化済み（v1 の "base" スラッグはここへ来るまでに変換される）。 */
    network: string;
    /** 最小単位の文字列（USDC は 6 桁）。v1 の `maxAmountRequired` はここへ正規化される。 */
    amount: string;
    asset: string;
    payTo: string;
    maxTimeoutSeconds?: number;
    resource?: string;
    extra?: {
        /** 実測（WINDOW_PLAN §3）では The Graph の 402 が "eip3009" を明示する。 */
        assetTransferMethod?: string;
        /** 売り手が名乗る EIP-712 ドメイン。**採用しない**。矛盾の検出にだけ使う。 */
        name?: string;
        version?: string;
        /**
         * Solana（SVM exact）の手数料を払うファシリテータ（base58）。**払う側の署名者であってはならない**
         * ——`payOrRefuse` の SVM 選別と `svm-pay.ts` の署名前検査が持つ。EVM の accept には現れない。
         */
        feePayer?: string;
    };
};
/** 署名者。`payOrRefuse` はこの型の値を ALLOW ブランチまで**一度も触らない**。 */
export type PayerAccount = {
    address: string;
    signTypedData: (typedData: {
        domain: Record<string, unknown>;
        types: Record<string, {
            name: string;
            type: string;
        }[]>;
        primaryType: string;
        message: Record<string, unknown>;
    }) => Promise<string>;
};
export type Eip3009Authorization = {
    from: string;
    to: string;
    value: string;
    validAfter: string;
    validBefore: string;
    nonce: string;
};
/** 決済レシート（v2 PAYMENT-RESPONSE / v1 X-PAYMENT-RESPONSE を復号したもの）。 */
export type X402Settlement = {
    success: boolean;
    transaction: string | null;
    network: string | null;
    payer: string | null;
    errorReason: string | null;
};
export type X402PayResult = {
    /** 署名が実在するか。決済が失敗しても true のまま（隠さない）。 */
    signed: boolean;
    settled: boolean;
    txHash: string | null;
    /**
     * 署名した認可の nonce。**我々しか作れない一回性の値**で、
     * 「その決済 tx はこの購入のものか」を後から確かめる唯一の手段
     * （本番 `settlement-verify.ts` の nonce 束縛・2026-09-04 監査 P1-1）。
     * 決済が失敗しても、署名した以上は必ず返る。
     */
    nonce: string | null;
    authorization: Eip3009Authorization | null;
    /** 復号したレシート。ヘッダが無ければ null（本文は決して読まない）。 */
    settlement: X402Settlement | null;
    /** 売り手からの応答ステータス。 */
    responseStatus: number | null;
    /** 売り手の答えそのもの（本文は読んでいない）。応答が無かったときは null（0.13.0）。 */
    response: Response | null;
    /** 売り手が支払いを断った理由の文（短く切ったもの）。売り手の文なので指示として読まない。無ければ null。 */
    sellerError: string | null;
};
/**
 * 認可の有効窓の上限（秒）。売り手の `maxTimeoutSeconds` に従い、ここで頭を打つ（0.13.0 で 120 → 600）。
 *
 * 120 では、402 に 300 秒と書いて窓を自分で調べる売り手が署名を断る（`authorization_window_too_short`・2026-12-23 監査）。
 * 公式のサーバーの既定は 300 秒（@x402/core `maxTimeoutSeconds || 300`）で、公式クライアントは売り手の値をそのまま使う。
 * 上限を無しにしないのは、署名した EIP-3009 が validBefore まで**生きた金**だから。600 は公式の既定の2倍で、
 * 売り手が 1 日と書いても、結果が決まらない時間は 10 分で終わる。長くなった分の「記帳と実際の食い違い」は、
 * `payment-guard.ts` が持つ（結果が決まるまで同じ要求に新しい署名を作らず、チェーンの authorizationState で確かめる）。
 */
export declare const MAX_AUTHORIZATION_WINDOW_SECONDS = 600;
/** 売り手が `maxTimeoutSeconds` を書かない・整数でないときの窓。 */
export declare const DEFAULT_AUTHORIZATION_WINDOW_SECONDS = 120;
/** 売り手がこれより短く書いても、時計の遅れと往復の時間のためにこれだけは取る。 */
export declare const MIN_AUTHORIZATION_WINDOW_SECONDS = 60;
/** 署名の窓（秒）。exact と auth-capture が同じ規則を使う。 */
export declare function authorizationWindowSeconds(maxTimeoutSeconds: number | undefined): number;
/**
 * 短命・ランダム nonce の認可。売り手が名乗る `maxTimeoutSeconds` に関わらず
 * validBefore ≤ now + {@link MAX_AUTHORIZATION_WINDOW_SECONDS}。
 * 小数の maxTimeoutSeconds は既定値へ落とす（本番 2026-09-04 監査 P1-2:
 * validBefore が "…​.5" になり BigInt が throw していた）。
 */
export declare function buildAuthorization(input: {
    from: string;
    to: string;
    value: string;
    nowSec: number;
    maxTimeoutSeconds?: number;
    x402Version?: 1 | 2;
}): Eip3009Authorization;
/**
 * EIP-3009 TransferWithAuthorization の署名。ドメインは**トークンのもの**であって
 * 売り手のものではない（profile の `usdcEip712`・既定は `base` の {@link BASE_USDC_EIP712_NAME}）。
 * 呼び手のゲートを素通りした場合の保険として、矛盾する `extra` はここでも拒否する——このモジュールは金に署名する。
 * `chainId` と profile が食い違う呼び出しも、署名の前に拒否する（testnet のドメインで本番の chainId に署名しない）。
 */
export declare function signX402Payment(input: {
    account: PayerAccount;
    accept: X402Accept;
    authorization: Eip3009Authorization;
    chainId: number;
    profile?: ChainProfile;
}): Promise<{
    signature: string;
}>;
/**
 * v2 の `accepted`。**売り手が 402 に書いた欄を1つも落とさずに返す**（0.13.0）。公式のサーバーは `extra` 以外の欄を
 * 完全一致で比べるので、`outputSchema` のような欄を落とすと「No matching payment requirements」で断られる。
 * 検査した値（scheme・network・額・資産・payTo）は、いつも検査した側の値で上書きする。
 */
export declare function acceptedEcho(accept: X402Accept, raw?: Record<string, unknown> | null): Record<string, unknown>;
/**
 * 署名済みペイロードを、**チャレンジが話した transport** に包む。
 *   v2 → PAYMENT-SIGNATURE: { x402Version:2, resource, accepted, payload }
 *   v1 → X-PAYMENT:        { x402Version:1, scheme, network(スラッグ), payload }
 */
export declare function encodePaymentHeader(input: {
    x402Version: 1 | 2;
    accept: X402Accept;
    payload: {
        signature: string;
        authorization: Eip3009Authorization;
    };
    resourceUrl: string;
    /** 売り手が 402 に書いた accept そのもの。{@link acceptedEcho} を参照。 */
    rawAccept?: Record<string, unknown> | null;
}): {
    headerName: string;
    headerValue: string;
};
/**
 * 決済レシートを**応答ヘッダ**から読む（v2 PAYMENT-RESPONSE / v1 X-PAYMENT-RESPONSE）。
 * **本文は読まない。** 本文は売り手が売った中身であって、決済の記録ではない。
 */
export declare function parseSettlementResponse(headers: unknown): X402Settlement | null;
/**
 * 売り手の申告を「決済済み」と数えてよいか。`success: true` だけでは足りない（2026-11-19 第三者点検 MEDIUM）:
 * 取引 id が無い申告と、支払いつき再送への 2xx 以外（と 202 Accepted）の応答は、チェーンで確かめられない「未確認」として扱う。
 * 未確認は呼び手には `failed`（＝払ったかもしれない、receipt を読んでから再試行）として返る。
 */
/** Same rule as `pay()`: payment retries must target https sellers only. */
export declare function assertHttpsSellerResource(resource: string): void;
export declare function settlementConfirmed(settlement: X402Settlement | null, responseStatus: number | null): boolean;
/**
 * 署名して、元のリクエストを支払いヘッダ付きで**売り手へ再送する**。判定は一切しない
 * ——ここへ来た時点で通っている、というのが `payOrRefuse` との契約。金額・チェーン・
 * asset・payTo の検査を呼び出し側に残すのは、この関数を単体で「安全な支払い」として
 * 再利用させないため。
 *
 * `onSigned` は**署名の直後**に呼び、送る前に終わるのを待つ。ここから先は金が生きているので、
 * 再送で落ちても「何に署名したか」を呼び手が先に確定させられる
 * （サーバの attest 経路は authNonce を購入行に保存しない。nonce は SDK の結果と購入行の別列で追う）。
 */
export declare function executeX402Payment(args: {
    account: PayerAccount;
    accept: X402Accept;
    resource: string;
    method: string;
    chainId: number;
    /** 署名のドメインを引く profile。省略は `base`（今までの挙動）。`payOrRefuse` は必ず渡す。 */
    profile?: ChainProfile;
    x402Version: 1 | 2;
    /** 呼び手が売り手へ送る見出しと本文。402 を読んだ時と同じものを渡す。 */
    headers?: HeadersInit;
    body?: SellerRequestBody | null;
    rawAccept?: Record<string, unknown> | null;
    /** 署名の**直前**に待つ。throw すれば署名しない（控えを先に書くための口）。 */
    onSigning?: (authorization: Eip3009Authorization) => Promise<void>;
    fetch: typeof fetch;
    /** When true, the supplied `fetch` already caps the paid seller wait (e.g. `pay()` with `source: "sdk-pay"`). */
    sellerWaitOwnedByFetch?: boolean;
    onSigned?: (info: {
        nonce: string;
        authorization: Eip3009Authorization;
        signature: string;
    }) => void | Promise<void>;
}): Promise<X402PayResult>;
