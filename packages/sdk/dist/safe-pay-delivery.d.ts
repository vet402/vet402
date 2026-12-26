export type SafePayDelivery = {
    /** 2xx, a body, and a Content-Type that matches the declared type. */
    delivered: boolean;
    /** True or false when the 402 declared an output shape. Null when it declared none. */
    shapeMatches: boolean | null;
    /**
     * "ok", or the first reason it fails: "no_response", "status_not_2xx", "empty_body", "incomplete_body",
     * "content_type_mismatch", "body_not_json", "shape_mismatch:<path>".
     */
    reason: string;
};
/** What the seller's 402 said about the answer it would send. */
export type DeclaredOutput = {
    /** Declared media type, for example "application/json". Null when the 402 names none. */
    mimeType: string | null;
    /** Declared JSON Schema for the body. Null when the 402 declares none this SDK can read. */
    outputSchema: Record<string, unknown> | null;
};
/**
 * JSON Schema wrappers ({type, example, …}) describe an example shape, not the paid answer shape.
 * A wrapper names `type` and `example`, with `format` at most. A real body with the same two field names
 * cannot be told apart from it, so that one is not verified either.
 */
export declare function isSchemaEnvelopeOnly(schema: Record<string, unknown>): boolean;
/** Decode the base64 JSON of a `payment-required` header. Null when it does not parse. */
export declare function decodePaymentRequired(raw: string | null): Record<string, unknown> | null;
/**
 * Read the declared media type and output shape from a decoded 402.
 * x402 v2 puts the type on `resource.mimeType`. v1 puts it on each accept as `mimeType` and the
 * shape on `outputSchema.output`. The Bazaar extension can carry the shape on
 * `extensions.bazaar.schema.properties.output` or `extensions.bazaar.info.output.schema`.
 * `payTo` picks the accept that was paid when there is more than one, and `network` picks it among
 * accepts that share that payTo. When several still fit and they declare different outputs, none is used.
 */
export declare function readDeclaredOutput(challenge: Record<string, unknown> | null, payTo?: string | null, network?: string | null): DeclaredOutput;
/** True when the answer's Content-Type matches the declared type. `*` wildcards are honoured. */
export declare function contentTypeMatches(declared: string | null, actual: string | null): boolean;
/**
 * Check `value` against the subset of JSON Schema that x402 sellers use: `type`, `properties`,
 * `required`, `items` and `enum`. Other keywords are ignored. Returns null when it matches, or
 * the JSON path of the first mismatch.
 */
export declare function shapeMismatch(schema: Record<string, unknown>, value: unknown, path?: string): string | null;
/** The B1 verdict for one answer. `body` is the full body as bytes. */
export declare function judgeDelivery(answer: {
    status: number;
    contentType: string | null;
    body: Uint8Array;
    broken?: boolean;
} | null, declared: DeclaredOutput): SafePayDelivery;
