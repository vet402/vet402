export type Vet402AfterPayInput = {
    /** CAIP-2 network, for example "eip155:8453". */
    network: string;
    /** Transaction hash on that network. */
    transaction: string;
    paymentResponse?: undefined;
    /** The wallet that paid. When set, vet402 reads the transfer from this wallet in the transaction. */
    payer?: string;
    /** The https URL you paid. Without it vet402 looks the transaction up in its own index. */
    url?: string;
    method?: string;
} | {
    /** The seller's PAYMENT-RESPONSE header (base64 JSON). */
    paymentResponse: string;
    network?: undefined;
    transaction?: undefined;
    payer?: string;
    url?: string;
    method?: string;
};
export type Vet402AfterPayOptions = {
    apiBase?: string;
    fetch?: typeof fetch;
    signal?: AbortSignal | null;
    timeoutMs?: number;
};
export type Vet402AfterPayResult = {
    type: "after_pay.v1";
    payment: {
        found: boolean;
        network: string;
        tx: string;
        block: string | null;
        from: string | null;
        to: string | null;
        asset: string | null;
        amount: string | null;
        status: "confirmed" | "failed" | "not_found" | "unsupported_network";
        explorer: string | null;
        as_of: string;
    };
    payee: {
        status: "match" | "payee_match_asset_unverified" | "mismatch" | "no_listing" | "no_declaration" | "not_checked";
        paid_to: string | null;
        listing: {
            url: string;
            method: string;
            declared_pay_to: string | null;
            catalog_status: "listed" | "delisted" | "unknown";
            matched_by: "url" | "settlement_index" | "payee_index";
        } | null;
        listings_checked: number;
        declared_pay_tos: string[];
        declared_pay_tos_total: number;
        listings_declaring_paid_to: number | null;
    };
    delivery: {
        status: "delivered" | "not_delivered" | "mixed" | "no_settled_record" | "no_record_in_active_listings" | "not_checked";
        window_days: number;
        network: string | null;
        counts_scope: "paid_chain" | "all_chains" | null;
        purchase_networks: string[];
        paid_attempts_30d: number | null;
        delivered_30d: number | null;
        settled_not_delivered_30d: number | null;
        delivery_rate_band_30d: string | null;
        last_delivered_at_30d: string | null;
        record_url: string | null;
        note: string | null;
    };
    refund_basis: {
        grounds: string[];
        summary: string;
    };
    as_of: string;
    documentation: string;
};
export declare class Vet402AfterPayError extends Error {
    readonly status: number | null;
    readonly code: string;
    constructor(code: string, status: number | null, message: string);
}
export declare function vet402AfterPay(input: Vet402AfterPayInput, options?: Vet402AfterPayOptions): Promise<Vet402AfterPayResult>;
