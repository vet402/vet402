// raw_response_meta.requestUserAgentKind（2026-12-08）は内部専用。公開面（export・API・ページ）が読まないことを固定する。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { REQUEST_USER_AGENT_KINDS, requestUserAgentKindOf } from "@/lib/observatory/request-user-agent-kind";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|md|mdx|json)$/.test(name)) out.push(p);
  }
  return out;
}

test("requestUserAgentKind を読むのはランナーと request-as-sent だけ（公開の書き出し・API・ページは読まない）", () => {
  const allowed = new Set([
    "src/lib/observatory/l1-runner.ts",
    "src/lib/observatory/request-as-sent.ts",
    "src/lib/observatory/request-user-agent-kind.ts",
  ]);
  const hits = [...walk("src"), ...walk("public")].filter((f) => readFileSync(f, "utf8").includes("requestUserAgentKind") && !allowed.has(f));
  assert.deepEqual(hits, []);
});

test("語彙は 3 つで、知らない値とキーが無い行は null", () => {
  assert.deepEqual([...REQUEST_USER_AGENT_KINDS], ["vet402", "browser_like", "blind"]);
  for (const k of REQUEST_USER_AGENT_KINDS) assert.equal(requestUserAgentKindOf(k), k);
  assert.equal(requestUserAgentKindOf(undefined), null);
  assert.equal(requestUserAgentKindOf("Mozilla/5.0"), null);
});
