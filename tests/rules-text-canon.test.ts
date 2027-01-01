// ============================================================
// 判定の規則の文は 1 か所（src/lib/decision/rules-text.ts・reason-codes.ts・fix-modes.ts の BUCKET_DOCS）から出す
// （2026-09-29 監査 7 周目・オーナーの確認）。静的な面は scripts/gen-rules-text.ts が書き出し、ここで一致しないと落ちる。
// 直し方: `npx tsx scripts/gen-rules-text.ts` を打って、書き出された差分を commit する。
// ============================================================
import { apiDocsPageText } from "./lib/api-docs-source";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderAll } from "../scripts/gen-rules-text";
import { decisionRulesTextAt, publishedDecisionRulesVersion, VERDICT_DOCS } from "@/lib/decision/rules-text";
import {
  CELO_ACCEPT_VERDICT_RULES_ROW,
  L2_CATALOG_SIBLING_SHADOW_RULES_ROW,
  L2_EXAMPLE_QUERY_SIBLING_RULES_ROW,
  l2CatalogSiblingShadowAt,
  l2ExampleQuerySiblingL2At,
  NAMED_NETWORK_RULES_ROW,
  PAY_TO_SANCTIONS_BLOCK_RULES_ROW,
  rulesVersionAt,
} from "@/lib/decision/rules-version";
import { BUCKET_DOCS, LATE_LINK_PENDING_MINUTES } from "@/lib/sellers/fix-modes";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import { SELLER_EXPORT_COLUMN_NOTES } from "@/lib/sellers/export";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const BEFORE = new Date("2026-12-04T23:59:59.000Z");
const AFTER = new Date("2026-12-05T00:00:00.000Z");

test("静的な面（llms-full-prose.txt・openapi.yaml・MCP の生成物）は正典から書き出したものと一致する", () => {
  for (const f of renderAll(ROOT)) {
    assert.ok(f.current.length > 0, `${f.path} が無い`);
    assert.equal(f.current === f.expected, true, `${f.path} が正典と食い違う。npx tsx scripts/gen-rules-text.ts を打つ`);
  }
});

test("規則 2027-01-02.1 の発効の後に書き出しても、静的な面は今の正典と一致する", () => {
  const at = new Date(Date.parse(L2_EXAMPLE_QUERY_SIBLING_RULES_ROW.effectiveAtUtc) + 1_800_000);
  for (const f of renderAll(ROOT, at)) {
    assert.equal(f.current === f.expected, true, `${f.path} が ${at.toISOString()} の正典と食い違う（STALE）`);
  }
  assert.match(
    read("public/llms-full-prose.txt"),
    new RegExp(`Rules ${publishedDecisionRulesVersion(new Date()).replace(/\./g, "\\.")} `),
  );
  assert.match(read("public/llms-full-prose.txt"), /when the row vet402 paid through names no required output keys/);
  assert.match(read("public/llms-full-prose.txt"), /when pay_to_flags is not empty, recommendation is BLOCK with pay_to_on_public_sanctions_list/);
  assert.match(read("public/llms-full-prose.txt"), /shows one answer and is not a required mark\./);
  assert.match(read("public/llms-full-prose.txt"), /Since rules 2026-12-30\.2, when you name a network, .* and the last delivery was on another network, an ALLOW is given as a WARN with network_not_delivered/);
  assert.match(read("public/llms-full-prose.txt"), /Since rules 2026-12-27\.2, when this listing's pay_to differs/);
  assert.match(read("public/llms-full-prose.txt"), /sibling listing with the same resource, pay_to and network/);
  assert.match(read("public/llms-full-prose.txt"), /no L0 probe of its own/);
  assert.match(read("public/llms-full-prose.txt"), /contentMediaType such as image\/png/);
  assert.match(read("public/llms-full-prose.txt"), /listing of the same resource on another network/);
});

test("規則 2027-01-05.1 の文は発効の後の正典にだけ入る", () => {
  const before = new Date(Date.parse(CELO_ACCEPT_VERDICT_RULES_ROW.effectiveAtUtc) - 1);
  const after = new Date(Date.parse(CELO_ACCEPT_VERDICT_RULES_ROW.effectiveAtUtc) + 1_800_000);
  assert.equal(decisionRulesTextAt(before).includes("when you name Celo (eip155:42220)"), false);
  const text = decisionRulesTextAt(after);
  for (const part of ["when you name Celo (eip155:42220)", "fresh enough for a Celo purchase", "passes the gate vet402 uses for its own Celo purchases", "Every recipient that passes that gate", "allow_without_l1=true"]) {
    assert.ok(text.includes(part), part);
  }
});

test("2027-01-01T23:00Z は 2027-01-01.1 のままで、例クエリ L2 は無効", () => {
  const at = new Date("2027-01-01T23:00:00.000Z");
  assert.equal(l2ExampleQuerySiblingL2At(at), false);
  assert.equal(rulesVersionAt(at), L2_CATALOG_SIBLING_SHADOW_RULES_ROW.version);
  const text = decisionRulesTextAt(at);
  assert.equal(text.includes("declared example query also counts for the content check"), false);
});

test("2027-01-02.1 発効後は例クエリの文が載る", () => {
  const at = new Date(Date.parse(L2_EXAMPLE_QUERY_SIBLING_RULES_ROW.effectiveAtUtc) + 1_800_000);
  assert.equal(l2ExampleQuerySiblingL2At(at), true);
  assert.equal(rulesVersionAt(at), L2_EXAMPLE_QUERY_SIBLING_RULES_ROW.version);
  assert.match(decisionRulesTextAt(at), /declared example query also counts for the content check/);
});

test("2027-01-01T00:30Z は 2026-12-31.1 のままで、影は無効", () => {
  const at = new Date("2027-01-01T00:30:00.000Z");
  assert.equal(l2CatalogSiblingShadowAt(at), false);
  assert.equal(rulesVersionAt(at), PAY_TO_SANCTIONS_BLOCK_RULES_ROW.version);
  const text = decisionRulesTextAt(at);
  assert.equal(text.includes("when the row vet402 paid through names no required output keys"), false);
});

test("規則 2026-12-31.1 の時点の正典は catalog shadow の文をまだ含まない", () => {
  const at = new Date(Date.parse(PAY_TO_SANCTIONS_BLOCK_RULES_ROW.effectiveAtUtc) + 1_800_000);
  const text = decisionRulesTextAt(at);
  assert.match(text, new RegExp(`^Rules ${PAY_TO_SANCTIONS_BLOCK_RULES_ROW.version.replace(/\./g, "\\.")} `));
  assert.ok(!text.includes("when the row vet402 paid through names no required output keys"));
});

test("規則 2026-12-12.3 の発効の後（2026-12-13）の正典は、L2 兄弟の文をまだ含まない", () => {
  const at = new Date("2026-12-13T00:00:01.000Z");
  const text = decisionRulesTextAt(at);
  assert.match(text, /^Rules 2026-12-12\.3 /);
  assert.ok(!text.includes("sibling listing with the same resource"));
});

test("動的な面（/docs/api・llms-full.txt・MCP の説明）は正典を import して埋め込む", () => {
  const docs = apiDocsPageText();
  assert.match(docs, /decisionRulesTextAt/);
  assert.match(docs, /publishedDecisionRulesVersion/);
  assert.match(docs, /VERDICT_DOCS\[v\]/);
  assert.match(docs, /Reason codes \(rules \{rulesVersion\}\)/);
  assert.match(read("src/app/llms-full.txt/route.ts"), /decisionRulesTextAt\(at\)/);
  const mcp = read("packages/mcp-server/src/index.ts");
  assert.match(mcp, /from "\.\/rules-text\.generated\.js"/);
  assert.match(mcp, /^\s+DECISION_RULES_TEXT,$/m);
  assert.equal(publishedDecisionRulesVersion(BEFORE), rulesVersionAt(BEFORE));
  assert.equal(publishedDecisionRulesVersion(AFTER), rulesVersionAt(AFTER));
  assert.match(
    read("packages/mcp-server/src/rules-text.generated.ts"),
    // 生成物は書き出した時点の版を持つ（2026-12-05: BEFORE 固定だと発効の後に静的な面の検査と食い違って必ず落ちた）。
    new RegExp(rulesVersionAt(new Date()).replace(/\./g, "\\.")),
    "npx tsx scripts/gen-rules-text.ts で MCP 生成物を書き出す",
  );
});

test("手で書いた古い規則の文が面に残っていない（旧版の版番号・消した語）", () => {
  const surfaces = [
    "src/app/docs/api/page.tsx",
    "src/app/llms-full.txt/route.ts",
    "public/llms.txt",
    "public/llms-full-prose.txt",
    "docs/openapi.yaml",
    "packages/mcp-server/src/index.ts",
    "src/components/site/sellers/DecisionAnswer.tsx",
  ];
  for (const s of surfaces) {
    const src = read(s);
    // 「Rules 2026-09-29.3:」「Rules 2026-09-29.3 (rules_version)」の形の規則の文（「(rules 2026-09-29.2)」のような導入の版の注記は除く）
    assert.doesNotMatch(src, /[Rr]ules 2026-09-29\.[0-3](:| \(|\. )/, `${s}: 旧版の規則の文`);
    assert.doesNotMatch(src, /l0_unverified_single_fail_unconfirmed/, `${s}: 消した語`);
    assert.doesNotMatch(src, /once is (a )?WARN,? (and )?twice (or more )?is (a )?BLOCK/i, `${s}: 旧規則（2 回で BLOCK）`);
  }
});

test("区分の説明は BUCKET_DOCS の 1 か所（export.csv の列の説明・規則の文が同じ語を使う）", () => {
  const at = new Date();
  const rulesText = decisionRulesTextAt(at);
  for (const d of Object.values(BUCKET_DOCS)) {
    assert.ok(SELLER_EXPORT_COLUMN_NOTES.includes(d), `export の説明に無い: ${d.slice(0, 30)}`);
    assert.ok(rulesText.includes(d), `規則の文に無い: ${d.slice(0, 30)}`);
  }
  assert.ok(rulesText.startsWith(`Rules ${rulesVersionAt(at)} `));
  assert.match(VERDICT_DOCS.BLOCK, /on the seller's side/);
  assert.match(VERDICT_DOCS.WARN, /unverified/);
});

test("理由コードの表（型以外を import しない純データ）に書いた数は定数と同じ", () => {
  assert.match(reasonCodeDocOf("l1_empty_2xx_settlement_unknown")!.meaning, new RegExp(`less than ${LATE_LINK_PENDING_MINUTES} minutes`));
});

test("監査 4 回目: npm に出す MCP の dist も、src の生成物と同じ規則の文を持つ（src だけ直して dist が古いまま出さない）", () => {
  const srcText = read("packages/mcp-server/src/rules-text.generated.ts");
  const distText = read("packages/mcp-server/dist/rules-text.generated.js");
  const lit = (t: string) => {
    const m = /export const DECISION_RULES_TEXT = ("(?:[^"\\]|\\.)*");/.exec(t);
    assert.ok(m, "DECISION_RULES_TEXT の文字列");
    return JSON.parse(m[1]!) as string;
  };
  assert.equal(lit(distText), lit(srcText), "cd packages/mcp-server && npm run build");
});

test("影の文は発効の前の生成に出ず、後の生成に出る。listings に古い言い回しが残らない", () => {
  const phrase = "when the row vet402 paid through names no required output keys";
  const t = Date.parse(L2_CATALOG_SIBLING_SHADOW_RULES_ROW.effectiveAtUtc);
  for (const f of renderAll(ROOT, new Date(t - 3_600_000))) assert.equal(f.expected.replace(/\s+/g, " ").includes(phrase), false, f.path);
  for (const f of renderAll(ROOT, new Date(t + 1_800_000))) assert.equal(f.expected.replace(/\s+/g, " ").includes(phrase), true, f.path);
  assert.equal(read("data/listings/openapi.json").includes("when a purchase checked the body against an output example in the live 402"), false);
});
