// 静的ページの lastmod を、その page ファイルの最終コミット日（git %cs）から書く。
// デプロイ時刻や new Date() は使わない。
//
//   npx tsx scripts/sitemap-lastmod.ts
//
// 出力: src/app/sitemap-lastmod.json
import { execFileSync } from "node:child_process";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const OUT = "src/app/sitemap-lastmod.json";

function walkPages(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      walkPages(path, out);
      continue;
    }
    if (name === "page.tsx" || name === "page.ts" || name === "page.mdx") out.push(path);
  }
}

export function gitCommitDay(file: string): string | null {
  const day = execFileSync("git", ["log", "-1", "--format=%cs", "--", file], { encoding: "utf8" }).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function sitemapLastmodMap(files: readonly string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const file of [...files].sort()) {
    const day = gitCommitDay(file);
    if (day) map[file] = day;
  }
  return map;
}

export function writeSitemapLastmod(root = process.cwd()): string {
  const files: string[] = [];
  walkPages(join(root, "src/app"), files);
  const relative = files.map((file) => file.slice(root.length + 1));
  const map = sitemapLastmodMap(relative);
  const text = `${JSON.stringify(map, null, 2)}\n`;
  writeFileSync(join(root, OUT), text, "utf8");
  return OUT;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${writeSitemapLastmod()}\n`);
}
