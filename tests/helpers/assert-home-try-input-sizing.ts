import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

type Rule = { selector: string; decls: string };

function collect(css: string, parent: string, out: Rule[]): void {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const selector = css.slice(i, open).trim();
    if (!selector) {
      i = open + 1;
      continue;
    }
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth += 1;
      else if (css[j] === "}") depth -= 1;
      j += 1;
    }
    const body = css.slice(open + 1, j - 1);
    const full = `${parent} ${selector}`.trim();
    out.push({ selector: full, decls: body.replace(/\{[^{}]*\}/g, " ") });
    collect(body, full, out);
    i = j;
  }
}

function pxAtLeast(value: string, min: number, where: string): void {
  const m = value.trim().match(/^(\d+)px$/);
  assert.ok(m, `${where} min-height must be px, got ${value.trim()}`);
  assert.ok(Number(m[1]) >= min, `${where} min-height ${value.trim()}`);
}

export function balancedBody(css: string, header: string): string {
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

export function assertNarrowMotionStops(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  const block = balancedBody(css, "@media (max-width: 768px)");
  assert.match(block, /animation:\s*none/);
  assert.match(block, /transform:\s*none/);
}

export function assertHeroColumnAt960(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  assert.match(css, /\.hero\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  const block = balancedBody(css, "@media (max-width: 768px)");
  assert.match(block, /\.hero\b[^{]*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
}

/** Classes a visitor can press on the home page. Each has to reach 44px at 768px and below. */
const PRESSABLE = ["btn", "btnQuiet", "input", "chip", "pillBtn", "tab", "copy", "compareBtn"] as const;

export function assertHomeTryInputSizing(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  collect(css, "", rules);
  const narrow = rules.filter((r) => r.selector.startsWith("@media (max-width: 768px) "));
  const names = (r: Rule, cls: string) => r.selector.split(",").some((x) => new RegExp(`\\.${cls}$`).test(x.trim()));
  const sizes = narrow.filter((r) => names(r, "input")).flatMap((r) => [...r.decls.matchAll(/font-size:\s*([^;]+)/g)].map((m) => m[1].trim()));
  assert.ok(sizes.length >= 1, "narrow .input sets a font size");
  for (const v of sizes) assert.match(v, /^(1rem|16px)$/, "a smaller input makes iOS zoom the page");
  for (const cls of PRESSABLE) {
    const all = rules.filter((r) => names(r, cls));
    const at768 = narrow.filter((r) => names(r, cls)).flatMap((r) => [...r.decls.matchAll(/min-height:\s*([^;]+)/g)]);
    const base = all.filter((r) => !r.selector.startsWith("@media")).flatMap((r) => [...r.decls.matchAll(/min-height:\s*([^;]+)/g)]);
    const effective = at768.length > 0 ? at768 : base;
    assert.ok(effective.length >= 1, `.${cls} has no min-height at 768px and below`);
    for (const h of effective) pxAtLeast(h[1], 44, `.${cls}`);
  }
}
