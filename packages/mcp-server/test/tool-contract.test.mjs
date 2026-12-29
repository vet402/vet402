// @vet402/mcp-server — tool contract (node:test).
//
// Two things this package promises the model, neither of which had a test:
//
//   1. every tool reports a failure as `isError: true` with a SANITIZED
//      message. A tool that swallowed an error into a normal text result
//      would read to the model as an answer — the worst possible failure mode
//      for a tool whose answers gate payments;
//   2. `check_payee_trust` tells the model that `degraded` / `signalsUnavailable`
//      outrank the recommendation (2026-08-22 audit: it did not).
//
// (1) is checked STRUCTURALLY against src/index.ts with the TypeScript
// compiler API rather than by importing it: importing index.ts calls `main()`
// at load, which connects a stdio transport and would never let the test
// process exit. AST over source is also immune to reformatting, unlike a
// regex over the file body.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import ts from "typescript";
import {
  KNOWN_ERROR_CODES,
  KNOWN_ERROR_EXPLANATIONS,
  LOOKUP_TIMEOUT_MESSAGE,
  sanitizeToolError,
} from "../dist/tool-errors.js";
import { VouchApiError } from "../dist/api-client.js";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------- sanitizeToolError ----------------

// 2026-09-07: the key-less per-IP window on /decision answers 429 `rate_limited`
// (src/lib/api/public-route.ts). It must reach the model as that word, not as
// `request_failed` — the two call for different next moves (wait vs. stop).
test("rate_limited (the server's key-less window word) passes the allow-list", () => {
  assert.ok(KNOWN_ERROR_CODES.has("rate_limited"));
  assert.equal(sanitizeToolError(new VouchApiError("rate_limited")), "rate_limited");
});

test("a known API code passes through unchanged (with its fixed explanation, if it has one)", () => {
  for (const code of KNOWN_ERROR_CODES) {
    const explanation = KNOWN_ERROR_EXPLANATIONS[code];
    assert.equal(sanitizeToolError(new Error(code)), explanation ? `${code}: ${explanation}` : code);
  }
});

test("an unknown error collapses to request_failed — nothing leaks", () => {
  const leaky = new Error(
    "connect ECONNREFUSED 10.0.0.5:5432 while calling https://x/?key=vouch_live_secret",
  );
  assert.equal(sanitizeToolError(leaky), "request_failed");
  assert.equal(sanitizeToolError("a bare string"), "request_failed");
  assert.equal(sanitizeToolError(undefined), "request_failed");
  assert.equal(sanitizeToolError({ message: "invalid_api_key" }), "request_failed");
});

test("a VouchApiError reason is appended to the code", () => {
  const error = new VouchApiError("attestation_unverifiable", "tx not found on chain");
  assert.equal(
    sanitizeToolError(error),
    "attestation_unverifiable: tx not found on chain",
  );
});

test("a timeout is named, not flattened into request_failed", () => {
  // The model's correct move differs: request_failed reads as "stop repeating
  // this", a timeout as "the upstream may answer on retry". Either way the
  // payee was NOT vetted, which the message says out loud.
  const timeout = new DOMException("The operation timed out.", "TimeoutError");
  assert.equal(sanitizeToolError(timeout), LOOKUP_TIMEOUT_MESSAGE);
  const aborted = new DOMException("Aborted.", "AbortError");
  assert.equal(sanitizeToolError(aborted), LOOKUP_TIMEOUT_MESSAGE);
  assert.match(LOOKUP_TIMEOUT_MESSAGE, /NOT checked/);
});

// ---------------- structural tool contract ----------------

/** Every `server.tool(name, description, schema, handler)` and `server.registerTool(name, config, handler)` call in index.ts. */
function registeredTools() {
  const file = join(PKG, "src/index.ts");
  const sf = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const tools = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ["tool", "registerTool"].includes(node.expression.name.getText(sf))
    ) {
      const [nameArg, descriptionArg] = node.arguments;
      const handlerArg = node.arguments[node.expression.name.getText(sf) === "tool" ? 3 : 2];
      tools.push({
        name: nameArg && ts.isStringLiteralLike(nameArg) ? nameArg.text : null,
        // The description may be a string literal or a joined array of them;
        // the raw text is enough to assert on its content either way.
        description: descriptionArg ? descriptionArg.getText(sf) : "",
        handler: handlerArg,
        sf,
      });
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return tools;
}

test("the AST actually found the tools (no vacuous pass)", () => {
  const names = registeredTools().map((t) => t.name);
  assert.deepEqual(names.sort(), [
    "attest_x402_payment",
    "audit_seller_code",
    "check_agent_trust",
    "check_payee_trust",
    // 製品定義書 §9.1（2026-09-02）: 新規統合は /decision を正規とする
    "check_resource_decision",
    "check_wallet_trust",
    "diagnose_x402_url",
    "explain_trust_score",
    "find_and_pay",
    // ETHOnline 2026 / WINDOW_PLAN §2 #2: 判定を返すだけでなく signer を握る唯一のツール
    "pay_if_trusted",
    // SAFE_PAY A4 (2026-12-06): safePay from @vet402/sdk with the wallet in this server's own env
    "safe_pay",
    // S9 (2026-12-29): the balance, the limits and what is not confirmed yet. Reads only
    "wallet_status",
  ]);
});

test("every tool reports failures as isError with a sanitized message", () => {
  for (const tool of registeredTools()) {
    const { handler, sf, name } = tool;
    assert.ok(handler, `${name}: no handler argument`);

    let catchClause = null;
    const findCatch = (node) => {
      if (ts.isCatchClause(node) && catchClause === null) catchClause = node;
      ts.forEachChild(node, findCatch);
    };
    ts.forEachChild(handler, findCatch);
    assert.ok(
      catchClause,
      `${name}: the handler has no catch — a thrown lookup would surface as a ` +
        "protocol error instead of a tool result the model can act on",
    );

    // 2026-08-23: catch の中身を直に見る形から、**どこかで** isError と
    // サニタイズが効いていることを見る形へ。スコア系3ツールは共有ヘルパ
    // scoreToolFailure() に降りたので、リテラルの照合では偽陽性になる。
    // 守りたい不変条件は「失敗が答えに見えないこと」で、書き方ではない。
    const body = catchClause.block.getText(sf);
    const viaHelper = /scoreToolFailure\(/.test(body);
    if (!viaHelper) {
      assert.match(
        body,
        /isError:\s*true/,
        `${name}: the catch block does not set isError: true — the model would ` +
          "read the failure as an answer",
      );
      assert.match(
        body,
        /sanitizeToolError\(/,
        `${name}: the catch block does not sanitize the error before returning it`,
      );
    }
  }
});

test("スコア系ツールは判定を型で返す（散文の約束に依存しない）", () => {
  // 2026-08-23 監査で契約を強くした。以前はここで「説明文が degraded は
  // recommendation より優先すると**言っている**か」を検査していた。だが散文は
  // モデルが無視できる。SDK の SpendGuard は同じ規律を型と分岐で強制していたのに、
  // エージェント統合の主経路である MCP だけが読解に依存していた。
  // いまの契約は decision / safe_to_pay というフィールドで、説明文は補助。
  // 判定そのものの不変条件は test/decision.test.mjs が固定する。
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(src, /scoreToolResult\(/, "構造化判定を通さずに応答を返している");
  assert.match(src, /decideFromScore/, "判定関数が使われていない");

  for (const name of ["check_payee_trust", "check_agent_trust", "check_wallet_trust"]) {
    const tool = registeredTools().find((t) => t.name === name);
    assert.ok(tool, `${name} is not registered`);
    assert.match(tool.description, /decision/, `${name}: 説明が decision を指していない`);
    assert.match(tool.description, /safe_to_pay/, `${name}: 説明が safe_to_pay を指していない`);
    assert.match(
      tool.description,
      /no answer is not an ALLOW/i,
      `${name}: 沈黙が ALLOW でないことを言っていない`,
    );
  }
});

// ---------------- evidence[].source (ETHOnline 2026 / WINDOW_PLAN §2 #3) ----------------
//
// 4 面パリティの MCP 面。`/decision` の evidence 行が「どの台帳の観測か」を名乗る
// ようになった以上、その行をそのままモデルへ渡す 2 本のツールは、値の意味を
// 説明文で名指ししなければならない。名前だけ渡して意味を伏せると、モデルは
// vet402 の台帳と The Graph の subgraph を同じ重みで足して読む——§3 の核
// （同じウォレットについて 2 つの源が違うことを言う）がいちばん要る場所で潰れる。
test("evidence[].source を返す 2 本のツールが、源の名前を説明文で名指ししている", () => {
  const src = readFileSync(join(PKG, "src/index.ts"), "utf8");
  const sf = ts.createSourceFile("index.ts", src, ts.ScriptTarget.Latest, true);
  /** server.tool("name", <description>, …) の説明文を取り出す。 */
  const descriptions = new Map();
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "tool" &&
      node.arguments.length >= 2 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      descriptions.set(node.arguments[0].text, node.arguments[1].getText(sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(descriptions.has("pay_if_trusted"), `AST がツールを拾えていない: ${[...descriptions.keys()].join(",")}`);
  for (const tool of ["check_resource_decision", "pay_if_trusted"]) {
    // 説明は配列リテラルなので、引用符・カンマ・改行を潰して 1 本の散文に戻してから見る。
    const text = (descriptions.get(tool) ?? "").replace(/["',\n]+/g, " ").replace(/\s+/g, " ");
    assert.match(text, /evidence\[\]/, `${tool} の説明が evidence[] に触れていない`);
    // 「どこかに source と vet402 と subgraph がある」だけでは弱い（2026-09-05 の変異で実測:
    // 説明から源の名指しを消しても、無関係な "resource" や "sources" が残って緑のままだった）。
    // **source という語のすぐ後ろで 2 つの源を名指ししていること**を見る。
    assert.match(text, /\bsource\b[\s\S]{0,120}vet402/, `${tool}: source の説明のそばに vet402 が無い`);
    assert.match(text, /\bsource\b[\s\S]{0,160}subgraph/, `${tool}: source の説明のそばに subgraph が無い`);
  }
});

// ---------------- caller policy (ETHOnline 2026 / WINDOW_PLAN §16.3) ----------------
//
// `price_above_ceiling` は SDK の呼び手側 policy の語で、A/B ではどのツールも返さなかった。
// 製品側で閉じた以上、読むだけのツールも policy を受け取り、サーバの `caller_policy` を
// 透過しなければならない。入力の有無を AST で見る（説明文ではなくスキーマ）。
test("check_resource_decision takes amountUsd / maxPerTxUsd / minL1Deliveries and names caller_policy", () => {
  const src = readFileSync(join(PKG, "src/index.ts"), "utf8");
  const sf = ts.createSourceFile("index.ts", src, ts.ScriptTarget.Latest, true);
  let schemaText = null;
  let descriptionText = null;
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "tool" &&
      node.arguments.length >= 3 &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === "check_resource_decision"
    ) {
      descriptionText = node.arguments[1].getText(sf);
      schemaText = node.arguments[2].getText(sf);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(schemaText, "check_resource_decision の入力スキーマが AST で取れない");
  for (const key of ["amountUsd", "maxPerTxUsd", "minL1Deliveries", "requireVet402Allow"]) {
    assert.match(schemaText, new RegExp(`\\b${key}\\s*:`), `check_resource_decision の入力に ${key} が無い`);
  }
  assert.match(descriptionText, /caller_policy/, "説明が caller_policy に触れていない");
  assert.match(descriptionText, /price_above_ceiling/, "説明が price_above_ceiling を名指ししていない");
});

// ---------------- D4（2026-09-07 第三者監査）: 文書は「payer / resource が無いとき何が走るか」を実装どおりに言う ----------------
//
// 実装（pay-if-trusted.ts 第 4 段）: resource / payee / amountUsd が無ければ `payment_target_unknown` で返り、
// 証拠の床と The Graph の読み（SDK の payOrRefuse の中）には進まない。index.ts は payer 未設定のとき
// resource 等を渡さないので同じ段で止まり、呼び手が支払い先を渡していたときだけ語を `payer_not_configured` に
// 置き換える。SKILL.md:271-272 と index.ts の説明が「still runs the whole gate」と言っていたのは実装と違う。
// ここは禁止形（誤った主張）を持つ——正解の写しは持たない。
test("pay_if_trusted の説明と SKILL.md は『関門を最後まで走らせる』と言わず、resource 無しで止まる段と語を実装どおりに言う", () => {
  const src = readFileSync(join(PKG, "src/index.ts"), "utf8");
  const sf = ts.createSourceFile("index.ts", src, ts.ScriptTarget.Latest, true);
  let descriptionText = null;
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "tool" &&
        node.arguments.length >= 3 && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === "pay_if_trusted") {
      descriptionText = node.arguments[1].getText(sf);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(descriptionText, "pay_if_trusted の説明が AST で取れない");
  assert.doesNotMatch(descriptionText, /still runs the whole gate/, "実装は resource 無しで第 4 段で止まる");
  assert.match(descriptionText, /payment_target_unknown/);
  assert.match(descriptionText, /payer_not_configured/);
  assert.match(descriptionText, /floors?[^.]*not (evaluated|applied|checked)|not (evaluated|applied|checked)[^.]*floors?/i, "床が評価されないことを言う");

  const skill = readFileSync(join(PKG, "../../SKILL.md"), "utf8");
  const section = skill.slice(skill.indexOf("## Actually paying"), skill.indexOf("## Why `source` matters"));
  assert.ok(section.length > 0, "SKILL.md の Actually paying 節が無い");
  assert.doesNotMatch(section, /still runs the whole gate/, "SKILL.md が実装と違う主張をしている");
  assert.match(section, /payment_target_unknown/);
  assert.match(section, /payer_not_configured/);
  assert.match(section, /floors?[^.]*not (evaluated|applied|checked)|not (evaluated|applied|checked)[^.]*floors?/i, "床が評価されないことを言う");
});
