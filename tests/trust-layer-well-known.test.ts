// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/trust-layer-well-known.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { GET as getKeys } from "@/app/.well-known/vet402-keys.json/route";
import { GET as getTrustKeys } from "@/app/.well-known/vet402-trust-keys.json/route";
import { GET as agentRedirect } from "@/app/.well-known/agent.json/route";
import { GET as agentCard } from "@/app/.well-known/agent-card.json/route";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { generateKeyPairSync } from "node:crypto";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";

function installTestSigningKey(): void {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  resetResponseSigningCacheForTests();
}

test("vet402-trust-keys.json matches vet402-keys.json kids", async () => {
  installTestSigningKey();
  resetResponseSigningCacheForTests();
  const a = (await getKeys().then((r) => r.json())) as { keys: { kid: string }[] };
  const b = (await getTrustKeys().then((r) => r.json())) as { keys: { kid: string }[] };
  assert.deepEqual(
    a.keys.map((k) => k.kid),
    b.keys.map((k) => k.kid),
  );
});

test("agent-card.json keeps find/check and appends safe_pay_plan by default", async () => {
  const prev = process.env.AGENT_TRUST_PROFILE_ENABLED;
  delete process.env.AGENT_TRUST_PROFILE_ENABLED;
  try {
    const res = await agentCard({} as import("next/server").NextRequest);
    const body = (await res.json()) as ReturnType<typeof agentCardForSettled>;
    assert.deepEqual(body.defaultInputModes, ["text/plain"]);
    assert.deepEqual(body.skills.map((s) => s.id), ["find", "check", "safe_pay_plan"]);
    const fromLib = agentCardForSettled(null);
    assert.deepEqual(body.skills[0], fromLib.skills[0]);
    assert.deepEqual(body.skills[1], fromLib.skills[1]);
  } finally {
    if (prev === undefined) delete process.env.AGENT_TRUST_PROFILE_ENABLED;
    else process.env.AGENT_TRUST_PROFILE_ENABLED = prev;
  }
});

test("agent-card.json appends agent_trust_profile and safe_pay_plan when the trust profile flag is on", async () => {
  const prev = process.env.AGENT_TRUST_PROFILE_ENABLED;
  process.env.AGENT_TRUST_PROFILE_ENABLED = "true";
  try {
    const res = await agentCard({} as import("next/server").NextRequest);
    const body = (await res.json()) as ReturnType<typeof agentCardForSettled>;
    assert.deepEqual(body.skills.map((s) => s.id), ["find", "check", "agent_trust_profile", "safe_pay_plan"]);
  } finally {
    if (prev === undefined) delete process.env.AGENT_TRUST_PROFILE_ENABLED;
    else process.env.AGENT_TRUST_PROFILE_ENABLED = prev;
  }
});

test("agent.json redirects to agent-card with 308", async () => {
  const req = new Request("https://vet402.com/.well-known/agent.json");
  const res = await agentRedirect(req as import("next/server").NextRequest);
  assert.equal(res.status, 308);
  assert.equal(res.headers.get("location"), "https://vet402.com/.well-known/agent-card.json");
});