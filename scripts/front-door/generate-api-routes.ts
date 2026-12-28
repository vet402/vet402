#!/usr/bin/env node
// docs/openapi.yaml → src/lib/front-door/api-routes.generated.ts。--check はずれていたら 1 で終わる。
// npm run listings:generate からも呼ばれる（openapi を変えた人が 1 つの命令で済むように）。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { apiRoutesFromOpenApi, renderApiRoutesModule } from "@/lib/front-door/api-routes";
import { loadOpenApiFromRepo } from "@/lib/listings/load-openapi";

const file = join(process.cwd(), "src/lib/front-door/api-routes.generated.ts");
const next = renderApiRoutesModule(apiRoutesFromOpenApi(loadOpenApiFromRepo() as Parameters<typeof apiRoutesFromOpenApi>[0]));
if (process.argv.includes("--check")) {
  const same = readFileSync(file, "utf8") === next;
  console.log(`api-routes: ${same ? "up to date" : "stale, run npx tsx scripts/front-door/generate-api-routes.ts"}`);
  if (!same) process.exit(1);
} else {
  writeFileSync(file, next);
  console.log("api-routes: wrote src/lib/front-door/api-routes.generated.ts");
}
