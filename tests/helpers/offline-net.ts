// ============================================================
// 外の接続に頼らない試験のための、名前引きと RPC の偽物（2026-12-30）。
// 入口: fakeDns、failingFetch。どちらも元に戻す関数を返す。src の動きは変えない。
//   - 接続の中身を偽物の fetchImpl で答える試験でも、safeFetch は先に名前を引く。その名前引きだけを固定する。
//   - 相手に届かない時の答えを見ている試験は、届かない事を固定する。
// ============================================================
import dnsPromises from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";

const PUBLIC_IP = "93.184.216.34";

/** hosts は公開の住所に解決する。ほかの名前は ENOTFOUND。 */
export function fakeDns(hosts: readonly string[] = []): () => void {
  const m = mock.method(dnsPromises, "lookup", (async (host: string) => {
    if (hosts.includes(host)) return [{ address: PUBLIC_IP, family: 4 }];
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND", hostname: host });
  }) as never);
  syncBuiltinESMExports();
  return () => {
    m.mock.restore();
    syncBuiltinESMExports();
  };
}

/** globalThis.fetch がどこにも届かない。 */
export function failingFetch(): () => void {
  const m = mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  return () => m.mock.restore();
}
