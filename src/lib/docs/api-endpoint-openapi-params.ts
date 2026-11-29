import { loadOpenApiFromRepo } from "@/lib/listings/load-openapi";
import type { ApiDocEndpoint } from "@/lib/docs/api-endpoints-data";

export type ApiDocParameter = {
  name: string;
  in: "query" | "path" | "header";
  required?: boolean;
  type: string;
  description?: string;
};

function docsPathToOpenApi(path: string): string {
  const [base, query] = path.split("?", 2);
  const normalized = base.replace(/:([^/]+)/g, "{$1}");
  return query ? `${normalized}?${query}` : normalized;
}

function opKey(method: string, path: string): string {
  return `${method} ${docsPathToOpenApi(path)}`;
}

let index: Map<string, ApiDocParameter[]> | undefined;

function resolveParam(raw: unknown): ApiDocParameter | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.$ref === "string") return null;
  if (typeof p.name !== "string" || typeof p.in !== "string") return null;
  const schema =
    p.schema && typeof p.schema === "object" ? (p.schema as Record<string, unknown>) : undefined;
  const type = typeof schema?.type === "string" ? schema.type : "string";
  return {
    name: p.name,
    in: p.in as ApiDocParameter["in"],
    required: Boolean(p.required),
    type,
    description: typeof p.description === "string" ? p.description : undefined,
  };
}

function buildIndex(): Map<string, ApiDocParameter[]> {
  const spec = loadOpenApiFromRepo();
  const paths = spec.paths ?? {};
  const out = new Map<string, ApiDocParameter[]>();
  for (const [path, item] of Object.entries(paths)) {
    if (!item || typeof item !== "object") continue;
    for (const method of ["get", "post", "delete", "put", "patch"] as const) {
      const op = (item as Record<string, unknown>)[method];
      if (!op || typeof op !== "object") continue;
      const rawParams = (op as { parameters?: unknown[] }).parameters ?? [];
      const params = rawParams.map(resolveParam).filter((p): p is ApiDocParameter => p !== null);
      if (params.length > 0) {
        out.set(`${method.toUpperCase()} ${path}`, params);
      }
    }
  }
  return out;
}

export function openApiParametersFor(ep: Pick<ApiDocEndpoint, "method" | "path">): ApiDocParameter[] {
  if (!index) index = buildIndex();
  const key = opKey(ep.method, ep.path);
  const basePath = ep.path.split("?", 1)[0]!;
  const baseKey = opKey(ep.method, basePath);
  return index.get(key) ?? index.get(baseKey) ?? [];
}