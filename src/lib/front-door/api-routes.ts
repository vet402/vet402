// ============================================================
// docs/openapi.yaml から口の一覧を抜き出す純関数（2026-12-28）。scripts/front-door/generate-api-routes.ts が
// api-routes.generated.ts を書き、/docs/api.md と /api の 404 の did_you_mean が同じ一覧を読む。
// 入口: apiRoutesFromOpenApi、renderApiRoutesModule。
// ============================================================
export type ApiRoute = {
  method: string;
  path: string;
  summary: string;
  /** true は API キーか署名つきの Bearer が要る口。 */
  key: boolean;
  /** 無いと 400 になる問い合わせの引数の名前。did_you_mean が呼べる形の見本を作るのに使う。 */
  needs: readonly string[];
};

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
/** 既定で閉じている口・運営の口は、初めて来た相手の一覧に載せない。 */
const LEFT_OUT = [/^\/api\/v1\/protect-bridge\//, /^\/api\/v1\/price-reference/, /^\/api\/v1\/spending-halt$/, /^\/api\/mcp$/];

type Parameter = { name?: string; in?: string; required?: boolean };
type Operation = { deprecated?: boolean; summary?: string; security?: Record<string, unknown>[]; parameters?: Parameter[] };
type Spec = { security?: Record<string, unknown>[]; paths?: Record<string, Record<string, unknown>> };

const needsKey = (security: Record<string, unknown>[] | undefined): boolean =>
  security !== undefined && security.length > 0 && !security.some((s) => Object.keys(s).length === 0);

export function apiRoutesFromOpenApi(spec: Spec): ApiRoute[] {
  const out: ApiRoute[] = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    if (LEFT_OUT.some((re) => re.test(path))) continue;
    for (const m of METHODS) {
      const op = item[m] as Operation | undefined;
      // やめる予定の口は、初めて来た相手に勧めない。
      if (!op || op.deprecated) continue;
      // 公開の文の決まり（ダッシュとセミコロンを使わない）に合わせる。
      const summary = (op.summary ?? "").replace("[Off on vet402.com] ", "").replace(/\s*—\s*/g, ": ").replace(/–/g, "-").replace(/;/g, ",").replace(/\s+/g, " ").trim();
      if (/^not served/i.test(summary)) continue;
      const needs = [...((item.parameters as Parameter[] | undefined) ?? []), ...(op.parameters ?? [])].flatMap((q) => (q.in === "query" && q.required && q.name ? [q.name] : []));
      out.push({ method: m.toUpperCase(), path, summary, key: needsKey(op.security ?? spec.security), needs });
    }
  }
  return out;
}

export function renderApiRoutesModule(routes: ApiRoute[]): string {
  return [
    "// 自動生成。手で直さない: npx tsx scripts/front-door/generate-api-routes.ts（元は docs/openapi.yaml）。",
    'import type { ApiRoute } from "./api-routes";',
    "",
    "export const API_ROUTES: readonly ApiRoute[] = [",
    ...routes.map((r) => `  { method: ${JSON.stringify(r.method)}, path: ${JSON.stringify(r.path)}, summary: ${JSON.stringify(r.summary)}, key: ${r.key}, needs: ${JSON.stringify(r.needs)} },`),
    "];",
    "",
  ].join("\n");
}
