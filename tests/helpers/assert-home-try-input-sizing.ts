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

export function assertReducedMotionStopsSpin(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  const block = balancedBody(css, "@media (prefers-reduced-motion: reduce)");
  const bodies = [...block.matchAll(/\.spin\b[^{]*\{([^}]*)\}/g)];
  assert.ok(bodies.length >= 1, "reduced-motion block sets .spin");
  for (const b of bodies) assert.match(b[1], /animation:\s*none/);
}

export function assertHeroColumnAt960(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  assert.match(css, /\.hero\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.2fr\) minmax\(0,\s*1fr\)/);
  const block = balancedBody(css, "@media (max-width: 960px)");
  assert.match(block, /\.hero\b[^{]*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
}

export function assertHomeTryInputSizing(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  collect(css, "", rules);
  const inputs = rules.filter((r) => /\.tryInput\b/.test(r.selector) && !/::/.test(r.selector));
  assert.ok(inputs.length >= 1);
  let sawBase = false;
  for (const r of inputs) {
    for (const s of r.decls.matchAll(/font-size:\s*([^;]+)/g)) {
      const v = s[1].trim();
      assert.match(v, /^(1rem|16px)$/, r.selector);
      if (!/@media/.test(r.selector) && v === "1rem") sawBase = true;
    }
    for (const h of r.decls.matchAll(/min-height:\s*([^;]+)/g)) pxAtLeast(h[1], 44, r.selector);
  }
  assert.ok(sawBase, "base .tryInput sets font-size: 1rem");
  for (const r of rules) {
    if (!/(\.btn\b|\.btnQuiet\b|\.tryGo\b)/.test(r.selector)) continue;
    for (const h of r.decls.matchAll(/min-height:\s*([^;]+)/g)) pxAtLeast(h[1], 44, r.selector);
  }
}