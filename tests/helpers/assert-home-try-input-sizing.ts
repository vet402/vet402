import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function assertHomeTryInputSizing(): void {
  const css = readFileSync("src/app/home-lp.module.css", "utf8");
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)];
  const inputRules = rules.filter((m) => /\.tryInput\b/.test(m[1]));
  assert.ok(inputRules.length >= 1);
  for (const m of inputRules) {
    const size = m[2].match(/font-size:\s*([^;]+)/);
    if (size) assert.match(size[1].trim(), /^(1rem|16px)$/);
    const h = m[2].match(/min-height:\s*(\d+)px/);
    if (h) assert.ok(Number(h[1]) >= 44, m[2]);
  }
  assert.match(inputRules[0][2], /font-size:\s*1rem/);
  for (const sel of ["\\.btn\\b", "\\.btnQuiet\\b", "\\.tryGo\\b"]) {
    for (const m of rules.filter((r) => new RegExp(sel).test(r[1]))) {
      const h = m[2].match(/min-height:\s*(\d+)px/);
      if (h) assert.ok(Number(h[1]) >= 44, m[1]);
    }
  }
}