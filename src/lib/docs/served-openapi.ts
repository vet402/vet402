// ============================================================
// 配る openapi を正典 docs/openapi.yaml から作る（2026-12-28）。/openapi.yaml・/openapi.json・/openapi-core.json が読む。
//   ・社内向けの注釈行（# で始まる行）を落とす
//   ・旗が下りている口を落とし、上がっている口からは「止まっている」の印を外す
// 行の並びはそのままにする（/openapi.yaml を行で読む見張りがあるため、YAML を書き直さない）。
// 入口: servedOpenApiYaml、servedOpenApi。
// ============================================================
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { routeIsOff } from "./off-routes";

const { load } = createRequire(import.meta.url)("js-yaml") as { load: (source: string) => unknown };

export const OFF_SUMMARY_MARK = "[Off on vet402.com] ";
const OFF_STATUS_LINE = /^ {6}x-vet402-status: "off"$/;

export function servedOpenApiYaml(source: string, isOff: (path: string) => boolean = routeIsOff): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of source.split("\n")) {
    if (/^\s*#/.test(line)) continue;
    const path = /^ {2}(\/\S*):\s*$/.exec(line)?.[1];
    if (path !== undefined) skipping = isOff(path);
    // 次の節（components: など、字下げの無い行）で終わる。
    else if (/^\S/.test(line)) skipping = false;
    if (skipping || OFF_STATUS_LINE.test(line)) continue;
    out.push(/^ {6}summary: /.test(line) ? line.replace(OFF_SUMMARY_MARK, "") : line);
  }
  return out.join("\n");
}

const canonical = () => readFileSync(join(process.cwd(), "docs", "openapi.yaml"), "utf8");

export function servedOpenApiText(): string {
  return servedOpenApiYaml(canonical());
}

export function servedOpenApi(): Record<string, unknown> {
  return load(servedOpenApiText()) as Record<string, unknown>;
}
