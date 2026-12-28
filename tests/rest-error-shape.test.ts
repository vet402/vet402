// REST の誤りの答えは error・message・documentation を持つ。
// まだそろっていない所は tests/fixtures/rest-error-shape-frozen.json に数で凍らせてある。
// 一覧に無いファイルは 0 でなければ落ち、一覧にあるファイルは数が増えたら落ちる。直したら一覧の数を下げる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { errorBody } from "@/lib/api/error-body";
import { incompleteErrorLiterals, scanErrorLiterals } from "./helpers/error-literals";

const frozen = JSON.parse(readFileSync("tests/fixtures/rest-error-shape-frozen.json", "utf8")) as Record<string, number>;

test("error・message・documentation のそろっていない答えが増えていない", () => {
  const now = scanErrorLiterals();
  assert.ok(Object.keys(now).length > 50, "走査が route を読めている");
  const grown = Object.entries(now).filter(([file, n]) => n > (frozen[file] ?? 0));
  assert.deepEqual(grown, [], "src/lib/api/error-body.ts の errorBody({ error, message }) で返す（message には正しい形と例）");
});

test("数え方: 欠けた物を数え、そろった物と errorBody は数えない", () => {
  const n = (body: string, inRoute = true) => incompleteErrorLiterals(`export const f = () => ${body};`, inRoute);
  assert.equal(n('NextResponse.json({ error: "x" }, { status: 400 })'), 1);
  assert.equal(n('NextResponse.json({ error: "x", message: "m" })'), 1);
  assert.equal(n('NextResponse.json({ error: a ? "x" : "y" })'), 1);
  assert.equal(n("NextResponse.json({ error: reason })"), 1);
  assert.equal(n('NextResponse.json({ error: "x" })', false), 1);
  assert.equal(n('NextResponse.json({ error: "x", message: "m", documentation: "d" })'), 0);
  assert.equal(n('NextResponse.json(errorBody({ error: "x", message: "m" }))'), 0);
  assert.equal(n('({ ok: false, error: NextResponse.json(errorBody({ error: "x", message: "m" })) })'), 0);
});

test("errorBody は documentation を足し、渡された物は変えない", () => {
  assert.deepEqual(errorBody({ error: "x", message: "m" }), { error: "x", message: "m", documentation: "https://vet402.com/docs/api" });
  assert.equal(errorBody({ error: "x", message: "m", documentation: "https://vet402.com/docs/receipts" }).documentation, "https://vet402.com/docs/receipts");
});
