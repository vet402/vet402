// 名簿の無い時の答えの見本を、main のソースから作る。枝のソースで作ると、枝が変えた答えを見本にしてしまう。
// 実行（main を checkout した作業場所の根で）:
//   TEST_DATABASE_URL=postgres://localhost/<使い捨て> GOLDEN_OUT=<枝>/tests/fixtures/block-list-no-list-golden/golden.json \
//     npx tsx --tsconfig tsconfig.json tests/fixtures/block-list-no-list-golden/generate-golden.mts
import fs from "node:fs";
import { execSync } from "node:child_process";
import { captureNoListMouths } from "../../helpers/block-list-mouths";
import { stripBlockListGoldenValue } from "../../helpers/block-list-golden";

if (!process.env.TEST_DATABASE_URL || !process.env.GOLDEN_OUT) {
  console.error("TEST_DATABASE_URL and GOLDEN_OUT are required");
  process.exit(1);
}
if (fs.existsSync("src/lib/decision/manual-list-enforce.ts")) {
  console.error("run this in a checkout that does not have the block list yet");
  process.exit(1);
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.DECISION_KEYLESS_READ = "1";
delete process.env.KEYLESS_DAILY_X402;

const decide = (deps: never, input: never) => (deps as { decide: (i: never) => Promise<unknown> }).decide(input);
const mouths = await captureNoListMouths({}, decide, decide);
const golden = { sourceCommit: execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(), mouths: stripBlockListGoldenValue(mouths) };
fs.writeFileSync(process.env.GOLDEN_OUT, `${JSON.stringify(golden, null, 2)}\n`, "utf8");
console.log(Object.keys(mouths).join(" "));
process.exit(0);
