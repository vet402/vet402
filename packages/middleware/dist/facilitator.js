// ============================================================
// @vet402/middleware/facilitator — one wrapper for an x402 facilitator.
//
// A facilitator already receives, for every payment, the seller's resource URL
// and payTo in `paymentRequirements`. This file reads vet402's seller answer
// (GET /check?url=…) for that URL and reports it, without changing how the
// facilitator verifies or settles.
//
// Defaults are chosen so wiring it in can never stop a facilitator's payments:
//   - mode "observe": the facilitator's own verify/settle answers are returned
//     unchanged; the vet402 result goes to `onResult` only.
//   - fail-open: a vet402 timeout, network error or non-200 is "unreadable",
//     never a refusal. failMode "closed" is an explicit opt-in.
//   - timeoutMs 150, enforced by the wrapper itself (not only by AbortSignal):
//     under "observe" verify and settle never wait for vet402 at all; under
//     "enforce" the lookup runs alongside the facilitator's own verify.
// mode "enforce" refuses only on the recommendations in `blockOn`
// (default ["BLOCK"]). WARN is never refused by default: vet402 caps sellers
// without independent evidence below ALLOW by design, so refusing WARN would
// refuse most sellers.
//
// vet402 never holds funds, never signs and never submits a transaction here.
// Zero runtime dependencies.
// ============================================================
/** Seller URL from v1 requirements.resource or v2 payload.resource.url. */
export function resourceUrlOf(requirements, payload) {
    const v1 = httpsUrl(requirements.resource);
    if (v1)
        return v1;
    if (payload && typeof payload === "object") {
        const r = payload.resource;
        if (r && typeof r === "object")
            return httpsUrl(r.url);
        return httpsUrl(r);
    }
    return null;
}
/** Rejects with a TimeoutError after ms even if the injected fetch ignores its AbortSignal. */
function withDeadline(work, ms) {
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const e = new Error("vet402 lookup deadline");
            e.name = "TimeoutError";
            reject(e);
        }, ms);
    });
    return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}
/**
 * Network names → CAIP-2, in lower case. x402 v1 sends names, and v2 sends CAIP-2. The names are the ones vet402's
 * server reads, plus the v1 test networks.
 */
const NETWORK_NAMES = new Map([
    ["base", "eip155:8453"],
    ["base-sepolia", "eip155:84532"],
    ["celo", "eip155:42220"],
    ["polygon", "eip155:137"],
    ["polygon-amoy", "eip155:80002"],
    ["kaia", "eip155:8217"],
    ["arc", "eip155:5042"],
    ["arc-testnet", "eip155:5042002"],
    ["ethereum", "eip155:1"],
    ["arbitrum", "eip155:42161"],
    ["optimism", "eip155:10"],
    ["avalanche", "eip155:43114"],
    ["avalanche-fuji", "eip155:43113"],
    ["bnb", "eip155:56"],
    ["bsc", "eip155:56"],
    ["tempo", "eip155:4217"],
    ["solana", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
    ["solana-mainnet", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
    ["solana-devnet", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"],
    ["stellar", "stellar:pubnet"],
    ["hedera", "hedera:mainnet"],
    ["keeta", "keeta:21378"],
    ["xrpl", "xrpl:0"],
    ["xrpl:mainnet", "xrpl:0"],
]);
/** CAIP-2 of a network name or id. Null when the name is not known. */
export function toCaip2(network) {
    if (typeof network !== "string")
        return null;
    const n = network.trim();
    const named = NETWORK_NAMES.get(n.toLowerCase());
    if (named !== undefined)
        return named;
    const id = /^([A-Za-z0-9-]{3,8}):([A-Za-z0-9-]{1,64})$/.exec(n);
    // The namespace is lower case. The reference keeps its case, because a Solana one is base58.
    return id === null ? null : `${id[1].toLowerCase()}:${id[2]}`;
}
function normalizePayTo(payTo) {
    return /^0x[0-9a-fA-F]{40}$/.test(payTo) ? payTo.toLowerCase() : payTo;
}
function httpsUrl(v) {
    if (typeof v !== "string" || v.length > 2048)
        return null;
    try {
        const u = new URL(v);
        return u.protocol === "https:" ? u.toString() : null;
    }
    catch {
        return null;
    }
}
/**
 * The reason codes that can stand next to `l0_fail` and are no BLOCK reason themselves: facts, and WARN reasons.
 * vet402's table is at https://vet402.com/docs/api#reason-codes. A code that is not here counts as a BLOCK reason.
 */
const NOT_A_BLOCK_REASON = new Set([
    "l1_delivered", "l1_not_attempted", "l1_stale", "l1_inconclusive", "l1_never_delivered", "l1_latest_failed",
    "l1_empty_2xx_settlement_unknown", "l1_paid_result_unseen", "l1_not_counted_vet402_side", "l1_not_counted_held",
    "l1_not_counted_no_charge", "l1_not_counted_unproven", "l1_not_counted_unconfirmed", "l1_waived_by_operator",
    "seller_refunded_failures", "l2_conform", "l2_conform_no_required_keys", "l2_conform_binary_media", "l2_undeclared",
    "l2_not_checked", "l2_example_mismatch", "l2_mismatch_unexplained", "offer_drifting", "payto_changed_unverified", "payto_changed_declared", "network_not_delivered",
    "dialect_mismatch", "data_thin",
]);
/**
 * Whether a BLOCK of one chain's listing counts for a payment on another chain. `l0_fail` compares the 402 with the
 * listing of its own chain, and a seller that moved to another chain has it on the old listing. So a BLOCK whose only
 * BLOCK reason is `l0_fail` does not count. Any other BLOCK does, also one without reasons.
 */
function blocksOtherChains(body) {
    if (body?.recommendation !== "BLOCK")
        return false;
    const codes = Array.isArray(body.reason_codes) ? body.reason_codes : [];
    return !codes.includes("l0_fail") || codes.some((code) => code !== "l0_fail" && !NOT_A_BLOCK_REASON.has(code));
}
export function createFacilitatorGate(config) {
    if (!config.apiUrl || !config.apiKey)
        throw new Error("vet402 facilitator gate: apiUrl and apiKey are required");
    const apiUrl = config.apiUrl.replace(/\/+$/, "");
    const mode = config.mode ?? "observe";
    const failMode = config.failMode ?? "open";
    const timeoutMs = config.timeoutMs ?? 150;
    const blockOn = new Set(config.blockOn ?? ["BLOCK"]);
    const cacheMs = (config.cacheSeconds ?? 60) * 1000;
    const now = config.now ?? (() => Date.now());
    const fetchFn = config.fetch ?? globalThis.fetch;
    const cache = new Map();
    function finish(partial, requirements) {
        let wouldBlock = false;
        if (partial.outcome === "unreadable")
            wouldBlock = failMode === "closed";
        else if (partial.outcome === "checked") {
            wouldBlock =
                (partial.recommendation !== null && blockOn.has(partial.recommendation)) ||
                    (config.blockOnPayToMismatch === true && partial.payToVerified === false);
        }
        const result = { ...partial, wouldBlock };
        if (config.onResult) {
            try {
                config.onResult(result, requirements);
            }
            catch {
                // the facilitator's logging must not change the payment path
            }
        }
        return result;
    }
    const inflight = new Map();
    async function compute(requirements, resource, network, key) {
        const t0 = now();
        const base = { resource, recommendation: null, notInCatalog: false, payToVerified: null, payToReason: network === null ? "network_unknown" : null };
        const read = (onNetwork, ms) => {
            const params = new URLSearchParams({ url: resource });
            if (onNetwork)
                params.set("network", onNetwork);
            return withDeadline((async () => {
                const res = await fetchFn(`${apiUrl}/check?${params.toString()}`, {
                    headers: { Authorization: `Bearer ${config.apiKey}`, Accept: "application/json" },
                    signal: AbortSignal.timeout(ms),
                });
                return res.ok ? { ok: true, body: (await res.json()) } : { ok: false, status: res.status };
            })(), ms);
        };
        let body;
        try {
            let answer = await read(network, timeoutMs);
            // No verdict for this chain. A BLOCK of the same URL on another chain can still count (blocksOtherChains). Both reads share timeoutMs.
            const noVerdictHere = answer.ok ? answer.body?.network_unmatched === true : answer.status === 400;
            const msLeft = Math.floor(timeoutMs - (now() - t0));
            if (network !== null && noVerdictHere && msLeft > 0) {
                const anyChain = await read(null, msLeft).catch(() => null);
                if (anyChain?.ok && blocksOtherChains(anyChain.body))
                    answer = anyChain;
            }
            if (!answer.ok) {
                return { ...base, outcome: "unreadable", reason: `vet402_http_${answer.status}`, latencyMs: now() - t0 };
            }
            body = answer.body;
        }
        catch (error) {
            const reason = error instanceof Error && error.name === "TimeoutError" ? "vet402_timeout" : "vet402_unreachable";
            return { ...base, outcome: "unreadable", reason, latencyMs: now() - t0 };
        }
        if (body === null || typeof body !== "object") {
            return { ...base, outcome: "unreadable", reason: "vet402_bad_body", latencyMs: now() - t0 };
        }
        const rec = body.recommendation;
        const recommendation = rec === "ALLOW" || rec === "WARN" || rec === "BLOCK" ? rec : null;
        const notInCatalog = body.not_in_catalog === true;
        let payToVerified = null;
        if (network && typeof requirements.payTo === "string" && Array.isArray(body.verified_pay_to_by_network)) {
            const onNetwork = body.verified_pay_to_by_network.filter((r) => !!r && typeof r === "object" && toCaip2(r.network) === network &&
                typeof r.pay_to === "string");
            if (onNetwork.length > 0) {
                const want = normalizePayTo(requirements.payTo);
                const hit = onNetwork.some((r) => normalizePayTo(r.pay_to) === want);
                // vet402 lists at most 10 recipients; a miss on a full list is "unknown", not "mismatch".
                payToVerified = hit ? true : body.verified_pay_to_by_network.length >= 10 ? null : false;
            }
        }
        const reason = notInCatalog
            ? "not_in_catalog"
            : recommendation === null
                ? "no_recommendation"
                : `recommendation_${recommendation.toLowerCase()}`;
        const result = {
            outcome: "checked",
            recommendation,
            notInCatalog,
            payToVerified,
            payToReason: base.payToReason,
            reason,
            resource,
            latencyMs: now() - t0,
        };
        if (cacheMs > 0) {
            cache.set(key, { at: now(), result });
            if (cache.size > 5000)
                cache.delete(cache.keys().next().value);
        }
        return result;
    }
    async function lookup(requirements, payload) {
        const resource = resourceUrlOf(requirements, payload);
        if (!resource) {
            return finish({ resource: null, recommendation: null, notInCatalog: false, payToVerified: null, payToReason: null, outcome: "skipped", reason: "no_https_resource", latencyMs: 0 }, requirements);
        }
        const network = toCaip2(requirements.network);
        const key = `${resource}\n${network ?? ""}\n${typeof requirements.payTo === "string" ? requirements.payTo : ""}`;
        if (cacheMs > 0) {
            const hit = cache.get(key);
            if (hit && now() - hit.at < cacheMs)
                return finish({ ...hit.result }, requirements);
        }
        // verify and settle for the same payment share one lookup when they overlap.
        let pending = inflight.get(key);
        if (!pending) {
            pending = compute(requirements, resource, network, key).finally(() => inflight.delete(key));
            inflight.set(key, pending);
        }
        return finish({ ...(await pending) }, requirements);
    }
    return { check: lookup };
}
export const VET402_INVALID_REASON = "vet402_blocked";
/**
 * Wrap a facilitator. Returns an object with the same verify/settle signatures.
 * observe: answers are untouched and nothing waits for vet402. enforce: a verify the facilitator accepted is
 * turned into { isValid: false, invalidReason: "vet402_blocked" }, and settle
 * returns { success: false, errorReason: "vet402_blocked", transaction: "",
 * network } without calling the facilitator — only when the result's wouldBlock is true.
 */
export function withVet402(facilitator, config) {
    const gate = createFacilitatorGate(config);
    const enforce = (config.mode ?? "observe") === "enforce";
    return {
        async verify(payload, requirements) {
            if (!enforce) {
                // observe never waits for vet402: the facilitator's answer goes back at its own speed.
                void gate.check(requirements, payload).catch(() => undefined);
                return facilitator.verify(payload, requirements);
            }
            const [answer, result] = await Promise.all([facilitator.verify(payload, requirements), gate.check(requirements, payload)]);
            if (result.wouldBlock && answer.isValid) {
                return { ...answer, isValid: false, invalidReason: VET402_INVALID_REASON };
            }
            return answer;
        },
        async settle(payload, requirements) {
            if (enforce) {
                const result = await gate.check(requirements, payload);
                if (result.wouldBlock) {
                    // x402 SettleResponse requires transaction and network even on failure.
                    return {
                        success: false,
                        errorReason: VET402_INVALID_REASON,
                        transaction: "",
                        network: typeof requirements.network === "string" ? requirements.network : "",
                    };
                }
                return facilitator.settle(payload, requirements);
            }
            void gate.check(requirements, payload).catch(() => undefined);
            return facilitator.settle(payload, requirements);
        },
    };
}
