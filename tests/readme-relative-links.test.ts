import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

const README_PATH = join(process.cwd(), "README.md");
const ROOT = dirname(README_PATH);

/** Markdown ](href) targets that should exist on disk (relative or repo-root paths). */
function relativeMarkdownLinks(markdown: string): string[] {
  const out: string[] = [];
  const re = /\]\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const raw = m[1]!.trim();
    if (!raw || raw.startsWith("#")) continue;
    const href = raw.split(/\s+/)[0]!;
    if (/^(https?:|mailto:|data:)/i.test(href)) continue;
    out.push(href);
  }
  return out;
}

function resolveReadmeTarget(href: string): string {
  const noFragment = decodeURIComponent(href.split("#")[0]!);
  if (!noFragment) return README_PATH;
  if (noFragment.startsWith("/")) return join(ROOT, noFragment.slice(1));
  return resolve(ROOT, noFragment);
}

test("root README relative links resolve to files or directories", () => {
  const markdown = readFileSync(README_PATH, "utf8");
  for (const href of relativeMarkdownLinks(markdown)) {
    const target = resolveReadmeTarget(href);
    assert.ok(existsSync(target), `README link ${href} -> missing ${target}`);
  }
});
