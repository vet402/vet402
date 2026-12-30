import http from "node:http";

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

function rpcResult(method) {
  switch (method) {
    case "eth_chainId":
      return "0x1079";
    case "eth_blockNumber":
      return "0x1";
    case "eth_getTransactionCount":
      return "0x1";
    case "eth_getBlockByNumber":
      return FAKE_BLOCK;
    case "eth_getCode":
      return "0x";
    case "eth_gasPrice":
      return "0x3b9aca00";
    case "eth_maxPriorityFeePerGas":
      return "0x0";
    case "eth_estimateGas":
      return "0x5208";
    case "eth_call":
    case "eth_simulateV1":
      return "0x";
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
      return "0x1";
  }
}

function answerOne(body) {
  const id = body.id ?? 1;
  const result = rpcResult(body.method);
  return { jsonrpc: "2.0", id, result };
}

export function createTempoRpcServer() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let parsed;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      parsed = {};
    }
    const batch = Array.isArray(parsed) ? parsed : [parsed];
    const out = batch.map((item) => answerOne(item));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(Array.isArray(parsed) ? out : out[0]));
  });
  return { server };
}

export async function listenRpc(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}