/**
 * Delivery rate over conclusive attempts (`n_attempts − n_inconclusive`).
 * No usable counts → null, which fails a written minDeliveryRate floor.
 */
export declare function deliveryRateOf(decision: unknown): number | null;
