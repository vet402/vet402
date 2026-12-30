import { createWalletClient, custom } from "viem";
import { tempo as tempoChain } from "viem/chains";

const FAKE_BLOCK = {
  number: "0x1",
  hash: "0x" + "11".repeat(32),
  parentHash: "0x" + "22".repeat(32),
  timestamp: "0x65a00000",
  gasLimit: "0x1c9c380",
  baseFeePerGas: "0x3b9aca00",
  miner: "0x0000000000000000000000000000000000000001",
  difficulty: "0x0",
  totalDifficulty: "0x0",
  size: "0x0",
  gasUsed: "0x0",
  transactions: [],
  uncles: [],
};

/** Minimal viem client: no live Tempo RPC (offline tests). */
export function mockTempoWalletClient(account) {
  const transport = custom({
    async request({ method }) {
      switch (method) {
        case "eth_chainId":
          return `0x${tempoChain.id.toString(16)}`;
        case "eth_getTransactionCount":
          return "0x1";
        case "eth_getBlockByNumber":
          return FAKE_BLOCK;
        case "eth_gasPrice":
          return "0x3b9aca00";
        case "eth_estimateGas":
          return "0x5208";
        case "eth_call":
          return "0x000000000000000000000000000000000000000000000000000000000003e8";
        case "eth_sendRawTransaction":
        case "eth_sendTransaction":
          return "0x" + "ab".repeat(32);
        case "eth_getTransactionReceipt":
          return {
            status: "0x1",
            transactionHash: "0x" + "ab".repeat(32),
            blockNumber: "0x1",
            logs: [],
          };
        default:
          return null;
      }
    },
  });
  return createWalletClient({
    account,
    chain: tempoChain,
    transport,
  });
}