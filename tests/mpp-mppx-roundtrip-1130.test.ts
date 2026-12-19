// 2026-11-30: a real pay CLI payment came back "402 again after payment". mppx echoes the
// challenge with request re-serialized as canonical JSON, so vet402 must issue canonical
// bytes or the challenge id (HMAC over the request bytes) fails. This runs the real mppx
// serializer over vet402's challenge and checks vet402's own credential checks accept it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Challenge, Credential } from "mppx";
import { buildMppSolanaChallenge, verifyMppChallengeId } from "../src/lib/paid-check/mpp-challenge";
import { parseMppCredentialHeader } from "../src/lib/paid-check/mpp-verify";

const secret = "test-secret";
const rails = { recipient: "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg", secretKey: secret } as never;

test("mppx round trip: the echoed challenge keeps the same request bytes and a valid id", async () => {
  const issued = await buildMppSolanaChallenge(rails, "2000", Date.now(), ["push", "pull"]);
  const challenge = Challenge.deserialize(issued.wwwAuthenticate);
  const header = Credential.serialize({ challenge, payload: { type: "transaction", transaction: "AAAA" } } as never);
  const parsed = parseMppCredentialHeader(header);
  assert.ok(!("error" in parsed), `parse failed: ${JSON.stringify(parsed)}`);
  const ch = parsed.challenge;
  assert.equal(ch.request, issued.requestB64, "echoed request bytes differ from the issued ones");
  assert.equal(verifyMppChallengeId(secret, ch.id, ch.realm, ch.method, ch.intent, ch.request, ch.expires), true);
  assert.equal(parsed.payload.type, "transaction");
});
