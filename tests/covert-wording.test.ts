// ============================================================
// 「名乗って買う」ことと、公開面の文言が一致していること（2026-09-05）。
//
// WHY: 方法論・state・FAQ・語彙の 4 面が「covert（覆面）で買っている」と書いて
// いた一方、実装は最初から vet402 を名乗る User-Agent を送っていた——しかも
// その方法論ページ自身への URL 付きで。上書きも回転も無い。看板と実装が食い違う
// のは、この製品にとって数字を間違えるのと同じ性質の欠陥になる（検算できる会社が
// 自分の測り方について嘘を書いていることになる）。
//
// この関門が守るのは 2 つ:
//   1. 公開面に "covert" が戻ってこない（訂正としての言及 1 箇所だけを許す）
//   2. 名乗る User-Agent が実装から消えない——「名乗って買う」と書いた以上、
//      名乗りをやめたら文言のほうが嘘になる
//
// docs/claims.yaml の corrections_* 4 件が why_unverifiable でこの検査を指している。
// ここを消すなら、あちらの根拠も同時に書き直すこと。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** 訂正としての言及だけを許す面と、その行に必ず入っている語。 */
const CORRECTION_MENTIONS: Record<string, string> = {
  "src/app/observatory/methodology/page.tsx": "2026-09-05 this page said",
  "src/components/observatory/MethodologyL1IdentityParagraph.tsx": "2026-09-05 this page said",
  "src/lib/observatory/methodology-l1-identity-copy.ts": "2026-09-05 this page said",
  "src/app/corrections/page.tsx": "never covert",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(p)) out.push(relative(ROOT, p));
  }
  return out;
}

test('"covert" は訂正としての言及以外に残っていない', () => {
  const offenders: string[] = [];
  for (const file of walk(join(ROOT, "src"))) {
    const lines = read(file).split("\n");
    lines.forEach((line, i) => {
      if (!/covert/i.test(line)) return;
      const allowed = CORRECTION_MENTIONS[file];
      if (allowed && read(file).includes(allowed)) return;
      offenders.push(`${file}:${i + 1} ${line.trim()}`);
    });
  }
  assert.deepEqual(
    offenders,
    [],
    `公開面が「覆面で買っている」と言っている。実装は名乗って買う:\n  ${offenders.join("\n  ")}`,
  );
});

test("L0 / L1 の実装は vet402 を名乗る User-Agent を送る（既定の購入）", () => {
  const l1 = read("src/lib/observatory/l1-runner.ts");
  const blind = read("src/lib/observatory/blind-purchase.ts");
  const l0 = read("src/lib/observatory/l0-probe.ts");
  const ua = "vet402-observatory-l1/1.0 (+https://vet402.com/observatory/methodology)";
  assert.ok(blind.includes(ua), `blind-purchase に既定 UA ${ua} が無い`);
  assert.ok(l1.includes("VET402_L1_USER_AGENT"), "L1 が既定 UA 定数を参照していない");
  assert.ok(l1.includes("httpUserAgent"), "L1 が UA を変数で送っていない");
  for (const probeUa of [
    "vet402-observatory-l0/1.0 (+https://vet402.com/observatory/methodology)",
    "vet402-observatory-l0-recheck/1.0 (+https://vet402.com/observatory/methodology)",
  ]) {
    assert.ok(l0.includes(probeUa), `L0 プローブに ${probeUa} が無い`);
  }
});

test("方法論は名乗って買うことを本文で述べている", async () => {
  const { methodologyL1IdentityHeading, methodologyL1IdentityBodyPlain } = await import(
    "../src/lib/observatory/methodology-l1-identity-copy"
  );
  const sample = {
    effectiveAtUtc: "2030-03-01T00:00:00.000Z",
    version: "2030-03-01.1",
  };
  const before = new Date("2030-02-28T23:59:00.000Z");
  const after = new Date("2030-03-01T00:00:00.000Z");
  assert.equal(methodologyL1IdentityHeading(before, sample), "vet402 buys under its own name");
  assert.match(methodologyL1IdentityBodyPlain(before, sample), /vet402-observatory-l1\/1\.0/);
  assert.equal(methodologyL1IdentityHeading(after, sample), "How vet402 buys");
  assert.ok(
    read("src/app/observatory/methodology/page.tsx").includes("MethodologyL1IdentityParagraph"),
    "methodology page must render dated L1 identity copy",
  );
});
