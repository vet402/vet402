import { test } from "node:test";
import assert from "node:assert/strict";
import { POOLED_SUFFIXES } from "@/lib/observatory/registered-domain";
import {
  CATALOG_TEMPORARY_HOST_SUFFIXES,
  catalogUsabilityOf,
  hostOnTemporaryTunnelHost,
} from "@/lib/observatory/catalog-usability";

test("CATALOG_TEMPORARY_HOST_SUFFIXES は POOLED_SUFFIXES と同じ", () => {
  assert.deepEqual(CATALOG_TEMPORARY_HOST_SUFFIXES, POOLED_SUFFIXES);
});

test("hostOnTemporaryTunnelHost: トンネル系だけ true", () => {
  assert.equal(hostOnTemporaryTunnelHost("mine.trycloudflare.com"), true);
  assert.equal(hostOnTemporaryTunnelHost("foo.bar.ngrok-free.dev"), true);
  assert.equal(hostOnTemporaryTunnelHost("api.stable.example.com"), false);
  for (const s of POOLED_SUFFIXES) {
    assert.equal(hostOnTemporaryTunnelHost(s), true, s);
    assert.equal(hostOnTemporaryTunnelHost(`x.${s}`), true, `x.${s}`);
  }
});

test("catalogUsabilityOf は既存フィールドを写すだけ", () => {
  const u = catalogUsabilityOf({
    totalEndpoints: 100,
    onTemporaryHost: 3,
    publishedPassActive: 40,
    l1: { endpointsDelivered: 5 },
  });
  assert.deepEqual(u, {
    totalOnRecord: 100,
    onTemporaryHost: 3,
    l0PassActive: 40,
    endpointsDelivered: 5,
  });
});

test("getObservatoryStats は catalogUsability と onTemporaryHost を返す", async () => {
  const { getObservatoryStats } = await import("@/lib/observatory/reader");
  const stats = await getObservatoryStats();
  assert.equal(typeof stats.onTemporaryHost, "number");
  assert.ok(stats.onTemporaryHost >= 0);
  assert.ok(stats.onTemporaryHost <= stats.totalEndpoints);
  assert.deepEqual(stats.catalogUsability.totalOnRecord, stats.totalEndpoints);
  assert.deepEqual(stats.catalogUsability.l0PassActive, stats.publishedPassActive);
  assert.deepEqual(stats.catalogUsability.endpointsDelivered, stats.l1.endpointsDelivered);
  assert.deepEqual(stats.catalogUsability.onTemporaryHost, stats.onTemporaryHost);
});