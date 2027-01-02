export declare const QUOTE_ANSWER_VERSION: 1;
export type QuoteKind = "number" | "string" | "boolean";
export type QuoteEntry = {
    /** UTF-16 positions in `text`. */
    start: number;
    end: number;
    source: string;
    /** RFC 6901 JSON Pointer into the body of `source`. */
    pointer: string;
    value: string;
    kind: QuoteKind;
};
export type QuoteAnswer = {
    v: typeof QUOTE_ANSWER_VERSION;
    text: string;
    quotes: QuoteEntry[];
    /** SHA-256 of the UTF-8 bytes of each quoted body. */
    sources: {
        name: string;
        sha256: string;
    }[];
    /** Every number in `text` outside the quotes, in reading order of the scan. Nobody checked these. */
    unquoted_numbers: string[];
};
export type FillQuotesInput = {
    /** Holes look like {{weather#/daily/0/max}}. */
    template: string;
    sources: Record<string, {
        body: string;
    }>;
    /** Numbers the template may write itself, character for character. */
    allow_numbers?: readonly string[];
};
export type FillQuotesResult = {
    ok: true;
    answer: QuoteAnswer;
} | {
    ok: false;
    problems: string[];
};
export type CheckQuoteItemState = "match" | "changed" | "source_changed" | "missing_body" | "pointer_missing";
export type CheckQuoteItem = {
    index: number;
    state: CheckQuoteItemState;
    source: string;
    pointer: string;
    value: string;
};
export type CheckQuotesResult = {
    verdict: "match" | "mismatch" | "unreadable";
    items: CheckQuoteItem[];
    problems: string[];
    unquoted_numbers: string[];
};
export declare function sha256Utf8Body(body: string): string;
export declare function fillQuotes(input: FillQuotesInput): FillQuotesResult;
export declare function checkQuotes(input: {
    answer: unknown;
    bodies: Record<string, string>;
}): CheckQuotesResult;
/** One line per quote, for a reader. Full hashes stay in `answer.sources`. */
export declare function formatQuoteSources(answer: QuoteAnswer): string;
