// ============================================================
// D1（2026-11-29 オーナー承認）: 紙の枠（枠線と影）は方法論の文書頁だけ。
// .sheet は全頁の列なので、枠を付けるのは .rfc-doc（方法論の頁の <main>）の中だけにする。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PAPER_APP_PAGE_PATHS } from "@/lib/design/paper-routes";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

/** セレクタがちょうど `selector` の規則の本文を全部返す（@layer や @media の中も含む）。 */
function ruleBodies(selector: string): string[] {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const sel = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (sel.split(",").map((s) => s.trim()).includes(selector)) out.push(m[2]);
  }
  return out;
}

test(".sheet itself draws no border and no shadow", () => {
  const bodies = ruleBodies(".sheet");
  assert.ok(bodies.length >= 1, "no .sheet rule found");
  for (const body of bodies) {
    assert.doesNotMatch(body, /\bborder\s*:/, body);
    assert.doesNotMatch(body, /\bbox-shadow\s*:/, body);
  }
});

// 2026-12-09: the paper frame is retired with the navy paper; document pages are plain white columns like every other page.
test(".rfc-doc .sheet draws no paper border or shadow", () => {
  const bodies = ruleBodies(".rfc-doc .sheet").join("\n");
  assert.doesNotMatch(bodies, /\bbox-shadow\s*:/);
});

test("every methodology page wraps its sheet in .rfc-doc", () => {
  for (const file of PAPER_APP_PAGE_PATHS) {
    const src = readFileSync(join(process.cwd(), file), "utf8");
    assert.match(src, /className="rfc-doc\b/, file);
  }
});

test("no other rule puts a border or shadow back on .sheet", () => {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const sel = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    for (const part of sel.split(",").map((s) => s.trim())) {
      if (!/\.sheet\b(?![-\w])/.test(part)) continue;
      if (part === ".rfc-doc .sheet") continue;
      assert.doesNotMatch(m[2], /\b(border|box-shadow)\s*:/, `${part} { ${m[2].trim()} }`);
    }
  }
});
