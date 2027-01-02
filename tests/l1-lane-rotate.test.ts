// レーン枠の後半は、ホストを順番に回す（laneFloorPick・2027-01-02）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { laneFloorCandidates, laneFloorPick } from "@/lib/observatory/l1-runner";

const RUN = 6 * 3_600_000;
const NOW = Date.parse("2027-01-03T00:01:00Z");
/** hosts[i] は i 番目の行のホスト。 */
const block = (hosts: number, each: number): string[] => Array.from({ length: hosts * each }, (_, i) => `h${Math.floor(i / each)}`);
const pick = (hosts: string[], run = 0, floor = 5, cap = 2) => laneFloorPick(hosts, floor, cap, NOW + run * RUN);

test("the first half of the slots is the top of the order, within the host cap, on every run", () => {
  for (let run = 0; run < 40; run++) assert.deepEqual(pick(block(40, 5), run).slice(0, 2), [0, 1]);
  assert.deepEqual(laneFloorPick(block(40, 5), 10, 2, NOW).slice(0, 5), [0, 1, 5, 6, 10]);
});

test("every host comes up within hosts / 3 runs, wherever the count starts", () => {
  const hosts = block(40, 5);
  for (let from = 0; from < 60; from++) {
    const seen = new Set<string>();
    for (let run = from; run < from + Math.ceil(40 / 3); run++) for (const i of pick(hosts, run)) seen.add(hosts[i]);
    assert.equal(seen.size, 40, `from run ${from}`);
  }
});

test("a host moves to its next listing on each lap, so every listing comes up", () => {
  const hosts = block(40, 5);
  const seen = new Set<number>();
  for (let run = 0; run < Math.ceil((40 * 5) / 3) + 1; run++) for (const i of pick(hosts, run)) seen.add(i);
  // The host at the top fills its two places with the first half, so the turn never reaches its other three listings.
  assert.deepEqual(hosts.map((_, i) => i).filter((i) => !seen.has(i)), [2, 3, 4]);
});

test("one run gives one answer, and the next run starts at its boundary", () => {
  const hosts = block(40, 5);
  const edge = Date.parse("2027-01-03T06:00:00Z");
  const at = (ms: number) => laneFloorPick(hosts, 5, 2, ms);
  assert.deepEqual(at(edge - RUN), at(edge - 1));
  assert.notDeepEqual(at(edge - 1), at(edge));
});

test("no row twice, no host over the cap, in order, and the slots fill when the hosts allow it", () => {
  for (let run = 0; run < 30; run++) for (const floor of [0, 1, 2, 3, 5, 20]) for (const cap of [1, 2, 3]) for (const hosts of [[], ["a"], ["a", "a", "a", "a"], ["a", "b", "a", "b", "a", "c"], block(3, 4), block(9, 1)]) {
    const got = pick(hosts, run, floor, cap);
    const per = (list: string[]) => list.reduce((m, h) => m.set(h, (m.get(h) ?? 0) + 1), new Map<string, number>());
    const room = [...per(hosts).values()].reduce((n, c) => n + Math.min(c, cap), 0);
    assert.deepEqual(got, [...new Set(got)].sort((a, b) => a - b));
    assert.ok([...per(got.map((i) => hosts[i])).values()].every((n) => n <= cap));
    assert.equal(got.length, Math.min(floor, room), JSON.stringify({ hosts, run, floor, cap }));
  }
});

test("laneFloorCandidates turns with the clock it is given", async () => {
  const rows = block(12, 2).map((host, i) => ({ id: `r${i}`, resource_url: `https://${host}.example/${i}`, method: "GET", price_amount: "1000", pay_to: "0x1", network: "eip155:8453", declared_schema: null, is_priority: false, is_mature: false }));
  const ids = async (now: number) => (await laneFloorCandidates({ lanes: [{ chain: "solana", ready: true }], floor: 5, now: () => now, fetchLane: async () => rows })).head.map((c) => c.id);
  const expected = (now: number) => laneFloorPick(block(12, 2), 5, 2, now).map((i) => `r${i}`);
  assert.deepEqual([await ids(NOW), await ids(NOW + RUN)], [expected(NOW), expected(NOW + RUN)]);
  assert.notDeepEqual(await ids(NOW), await ids(NOW + RUN));
});

test("Celo and Avalanche keep the order of their own query, which already spreads the hosts", async () => {
  const rows = block(12, 2).map((host, i) => ({ id: `r${i}`, resource_url: `https://${host}.example/${i}`, method: "GET", price_amount: "1000", pay_to: "0x1", network: "eip155:42220", declared_schema: null, is_priority: false, is_mature: false }));
  for (const chain of ["celo", "avalanche"] as const) for (const now of [NOW, NOW + RUN]) {
    const { head } = await laneFloorCandidates({ lanes: [{ chain, ready: true }], floor: 5, now: () => now, fetchLane: async () => rows });
    assert.deepEqual(head.map((c) => c.id), ["r0", "r1", "r2", "r3", "r4"]);
  }
});

test("a listing picked in one lane is not picked again in the next", async () => {
  const rows = ["a", "b", "c", "d", "e"].map((h) => ({ id: h, resource_url: `https://${h}.example/x`, method: "GET", price_amount: "1000", pay_to: "0x1", network: "eip155:8453" }));
  const out = await laneFloorCandidates({ lanes: [{ chain: "solana", ready: true }, { chain: "tempo", ready: true }], floor: 5, now: () => NOW, fetchLane: async () => rows });
  assert.deepEqual(out.counts, { solana: 5, tempo: 0 });
  assert.equal(new Set(out.head.map((c) => c.id)).size, 5);
});
