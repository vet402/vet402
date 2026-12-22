// ============================================================
// GET /.well-known/vet402-seller-plan. vet402.com serves this so the host
// can be proven on /sellers/plan. The body is the env token only when it
// matches /^[0-9a-f]{64}$/ exactly. Any other value is 404 with no body.
// The token is read on every request and is never logged.
// ============================================================

export const dynamic = "force-dynamic";

const TOKEN = /^[0-9a-f]{64}$/;
const NO_STORE = { "Cache-Control": "no-store" } as const;

function missing(): Response {
  return new Response(null, { status: 404, headers: NO_STORE });
}

export function GET(): Response {
  const token = process.env.SELLER_PLAN_SELF_PROOF_TOKEN;
  if (typeof token !== "string" || token.length !== 64 || !TOKEN.test(token)) return missing();
  return new Response(token, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
