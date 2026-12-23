// Robinhood Chain の偽物（2026-12-23）。createUsdgChainResolver が読む 5 つの RPC だけに答える。1 秒 10 ブロック。
import { decodeFunctionData, parseAbi, type Hex } from "viem";
import { padAddress, type JsonRpcCall } from "../../packages/rwa/rpc";
import { USDG } from "../../packages/rwa/x402";

const ABI = parseAbi(["function nonceBitmap(address owner, uint256 wordPos) view returns (uint256)"]);
const BLOCKS_PER_SEC = 10;
const hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;

type Use = { payer: string; nonce: bigint; block: number; tx: string | null; to: string; value: bigint };

export class FakeUsdgChain {
  readonly uses: Use[] = [];
  /** 読めない。 */
  down = false;
  /** ログの索引が遅れている。 */
  logsMissing = false;
  constructor(private readonly nowSec: () => number) {}

  head(): number {
    return this.nowSec() * BLOCKS_PER_SEC;
  }

  /** Permit2 が nonce を使った。tx が null なら、支払いではない使い方（取り消し）。 */
  use(u: { payer: string; nonce: bigint; to: string; value: bigint; tx: string | null }): void {
    this.uses.push({ ...u, payer: u.payer.toLowerCase(), to: u.to.toLowerCase(), block: this.head() });
  }

  consumed(payer: string, nonce: bigint): boolean {
    return this.uses.some((u) => u.payer === payer.toLowerCase() && u.nonce === nonce);
  }

  rpc = async (calls: JsonRpcCall[]): Promise<unknown[]> => {
    if (this.down) throw new Error("rpc down");
    return calls.map((c) => this.answer(c));
  };

  private answer(c: JsonRpcCall): unknown {
    const p = c.params as never[];
    if (c.method === "eth_getBlockByNumber") {
      const n = (p[0] as string) === "latest" ? this.head() : Number(p[0]);
      return { number: hex(n), timestamp: hex(Math.floor(n / BLOCKS_PER_SEC)) };
    }
    if (c.method === "eth_call") {
      const { args } = decodeFunctionData({ abi: ABI, data: (p[0] as { data: Hex }).data });
      const at = Number(p[1]);
      let word = 0n;
      for (const u of this.uses) {
        if (u.payer === args[0].toLowerCase() && u.nonce >> 8n === args[1] && u.block <= at) word |= 1n << (u.nonce & 255n);
      }
      return `0x${word.toString(16).padStart(64, "0")}`;
    }
    if (c.method === "eth_getLogs") {
      if (this.logsMissing) return [];
      const f = p[0] as { address: string; topics: string[]; fromBlock: string; toBlock: string };
      return this.uses
        .filter((u) => u.tx && f.address === USDG && f.topics[1] === padAddress(u.payer) && f.topics[2] === padAddress(u.to))
        .filter((u) => u.block >= Number(f.fromBlock) && u.block <= Number(f.toBlock))
        .map((u) => ({ transactionHash: u.tx, data: `0x${u.value.toString(16).padStart(64, "0")}` }));
    }
    if (c.method === "eth_getTransactionByHash") {
      const u = this.uses.find((x) => x.tx === (p[0] as string));
      return u ? { input: `0x13cd3b53${u.nonce.toString(16).padStart(64, "0")}` } : null;
    }
    throw new Error(`fake 4663: ${c.method}`);
  }
}
