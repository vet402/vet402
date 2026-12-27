import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function balancedBody(css: string, header: string): string {
  const at = css.indexOf(header);
  assert.ok(at >= 0, header);
  const open = css.indexOf("{", at);
  assert.ok(open > at, header);
  let depth = 0;
  let j = open;
  for (; j < css.length; j += 1) {
    if (css[j] === "{") depth += 1;
    else if (css[j] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, j);
    }
  }
  assert.fail(`unbalanced ${header}`);
}

/** First screen: two columns by default, one column from 768px down. Motion eases off under reduced motion. */
export function assertReducedMotionStopsSpin(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  const block = balancedBody(css, "@media (prefers-reduced-motion: reduce)");
  assert.match(block, /\.lp \*/);
  assert.match(block, /animation:\s*none/);
  assert.match(block, /transition:\s*none/);
}

export function assertHeroColumnAt960(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  assert.match(css, /\.hero\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  const block = balancedBody(css, "@media (max-width: 768px)");
  assert.match(block, /\.hero\b[^{]*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
}

export function assertHomeTryInputSizing(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.btn,\s*\n\.btnQuiet[\s\S]*min-height:\s*44px/);
  const narrow = balancedBody(css, "@media (max-width: 768px)");
  assert.match(narrow, /\.input\s*\{[^}]*font-size:\s*1rem/);
  assert.match(narrow, /\.input,[\s\S]*\.askRow > button[\s\S]*min-height:\s*44px/);
}