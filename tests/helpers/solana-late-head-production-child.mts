// NODE_ENV=production で solanaLateReadHeadTimeSeconds が context.__code の -32004 を歩けることだけを確かめる。
import { Connection } from "@solana/web3.js";
import { solanaLateReadHeadTimeSeconds } from "@/lib/settlements/recover-late";

const port = Number(process.env.SOLANA_LATE_HEAD_TEST_PORT);
const headOk = Number(process.env.SOLANA_LATE_HEAD_TEST_OK);
if (!Number.isFinite(port) || !Number.isFinite(headOk)) {
  console.error("missing SOLANA_LATE_HEAD_TEST_PORT or SOLANA_LATE_HEAD_TEST_OK");
  process.exit(1);
}

const conn = new Connection(`http://127.0.0.1:${port}`, { disableRetryOnRateLimit: true });
const t = await solanaLateReadHeadTimeSeconds(
  () => conn.getSlot("finalized"),
  (slot) => conn.getBlockTime(slot),
);
if (t !== headOk) {
  console.error("expected", headOk, "got", t);
  process.exit(1);
}