// Shared fake world for safePay tests: several fake sellers and a fake vet402. No network, no money.
import { createHash } from "node:crypto";

export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const API = "https://vet402.com/api/v1";
export const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64");
export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const now = () => new Date().toISOString();

export const payToOf = (i) => `0x${(i + 1).toString(16).padStart(40, "a")}`;

/**
 * sellers: { [url]: {
 *   verdict: "ALLOW" | "WARN" | "BLOCK" | "NONE" | "DEGRADED" | "SLOW" | "GARBLED",
 *   amount: string (micro USDC), payTo, hash: string | null | undefined (undefined = no field),
 *   alternatives: [{ url, hash, network }]  (rows vet402 attaches),
 *   paid: "ok" | "fail500" | "noTx" | "empty" | "wrongType",
 *   free: boolean (answers 200 with no 402),
 *   down: 503 | 502 | "unreachable" (the unpaid request gets that status with no 402, or the connection fails),
 *   mimeType, outputSchema, body
 * } }
 */
/** The URL without its query and fragment. */
export const bare = (url) => {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
};

export function world(sellers, { slowMs = 400 } = {}) {
  // Like vet402's /resolve (rule 2, 2026-12-07) a URL with a query finds the listing registered without it.
  const lookup = (url) => (url === null ? undefined : sellers[url] ?? sellers[bare(url)]);
  const seen = { seller: [], api: [], eip3009: [], receiptsSigned: 0, paidRequests: [], successfulPayments: 0 };
  const signer = {
    address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    signTypedData: async (t) => {
      if (t.primaryType === "TransferWithAuthorization") seen.eip3009.push({ to: t.message.to, value: String(t.message.value) });
      else seen.receiptsSigned += 1;
      return `0x${"ab".repeat(65)}`;
    },
  };
  const verdictBody = (url, s) => {
    const body = {
      subject: { type: "resource", id: "a".repeat(64) }, role: "payer", recommendation: s.verdict, reason_codes: ["l0_pass"],
      facts: { l0: { status: "pass" }, l1: { n_delivered: 3, n_attempts: 3 }, l2: { status: "undeclared" } },
      evidence: [], degraded: false, policy: "allow_only", rules_version: "test",
      scoredAt: now(), cacheExpiresAt: new Date(Date.now() + 300_000).toISOString(),
      verified_terms: {
        pay_to: s.payTo, asset: USDC, amount: s.amount, network: "eip155:8453", scheme: "exact",
        decimals: 6, protocol: "x402", purchase_id: null, verified_at: now(),
      },
      alternatives: (s.alternatives ?? []).map((a) => {
        const row = {
          host: new URL(a.url).host, resourceUrl: a.url, network: a.network === undefined ? "eip155:8453" : a.network,
          deliveredCount: 4, lastDeliveredAt: now(),
        };
        if (a.hash !== undefined) row.inputShapeHash = a.hash;
        return row;
      }),
    };
    if (s.hash !== undefined) body.inputShapeHash = s.hash;
    if (s.decisionDegraded) body.degraded = true;
    return body;
  };
  const fetchImpl = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init.headers);
    if (url.startsWith(`${API}/`)) {
      seen.api.push({ url, ua: headers.get("user-agent") });
      if (url.includes("/resolve?q=")) {
        const q = new URL(url).searchParams.get("q");
        const method = new URL(url).searchParams.get("method") ?? "GET";
        const s = lookup(q);
        if (!s || s.verdict === "NONE") {
          return json(200, { query: { kind: "url", value: q }, endpoints: [], not_found: { reason: "not_in_catalog", note: "t" }, disclaimer: "t" });
        }
        const id = createHash("sha256").update(`${method} ${q}`).digest("hex");
        return json(200, { resource: { resource_id: id, payee_id: `eip155:8453:${s.payTo}` } });
      }
      if (url.startsWith(`${API}/resources/`)) {
        const target = new URL(url).searchParams.get("url");
        const s = lookup(target);
        if (!s || s.verdict === "NONE") return json(404, { error: "not_found", host_known: false });
        if (s.verdict === "DEGRADED") return json(500, { error: "internal" });
        if (s.verdict === "GARBLED") return new Response("<html>", { status: 200 });
        if (s.verdict === "SLOW") {
          await new Promise((r) => setTimeout(r, slowMs).unref?.());
          return json(200, verdictBody(target, { ...s, verdict: "ALLOW" }));
        }
        return json(200, verdictBody(target, s));
      }
      return json(200, {});
    }
    const s = lookup(url);
    if (!s) throw new Error(`unknown seller ${url}`);
    const paid = headers.has("payment-signature");
    seen.seller.push({ url, paid, ua: headers.get("user-agent"), method: init.method ?? "GET", body: init.body ?? null });
    if (s.down !== undefined && !paid) {
      if (s.down === "unreachable") throw new TypeError("fetch failed");
      return new Response("unavailable", { status: s.down });
    }
    if (s.free) return new Response(s.body ?? '{"free":true}', { status: 200, headers: { "content-type": "application/json" } });
    if (!paid) {
      const challenge = {
        x402Version: 2,
        resource: { url, mimeType: s.mimeType ?? "application/json" },
        accepts: [{
          scheme: "exact", network: "eip155:8453", asset: USDC, amount: s.amount, payTo: s.payTo, maxTimeoutSeconds: 60,
          extra: { name: "USD Coin", version: "2" },
          ...(s.outputSchema ? { outputSchema: { output: s.outputSchema } } : {}),
        }],
      };
      return new Response("{}", { status: 402, headers: { "payment-required": b64(challenge) } });
    }
    seen.paidRequests.push(url);
    const tx = `0x${createHash("sha256").update(url).digest("hex")}`;
    const settle = { "payment-response": b64({ success: true, transaction: tx, network: "eip155:8453", payer: signer.address }) };
    switch (s.paid ?? "ok") {
      case "fail500":
        return new Response("boom", { status: 500 });
      case "noTx":
        return new Response('{"x":1}', { status: 200, headers: { "content-type": "application/json" } });
      case "empty":
        seen.successfulPayments += 1;
        return new Response("", { status: 200, headers: { ...settle, "content-type": "application/json" } });
      case "wrongType":
        seen.successfulPayments += 1;
        return new Response("<html>hi</html>", { status: 200, headers: { ...settle, "content-type": "text/html" } });
      case "truncated":
        seen.successfulPayments += 1;
        return new Response('{"a":', { status: 200, headers: { ...settle, "content-type": "application/json" } });
      default:
        seen.successfulPayments += 1;
        return new Response(s.body ?? '{"answer":42}', { status: 200, headers: { ...settle, "content-type": "application/json" } });
    }
  };
  return { seen, signer, fetchImpl };
}

/** Deterministic PRNG (mulberry32) for the property test, so a failure can be replayed from its seed. */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
