// 頁が名指しする版の @vet402/sdk。packages/sdk の組み立て済みのファイルで、npm に出す物と同じ。
// SDK_DIR、SDK_TYPES、loadSdk、linkModules を export する。
import { mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Sdk from "@vet402/sdk";

export const SDK_DIR = resolve("packages/sdk");
/** TypeScript の paths。例の import を SDK_DIR の型へ向ける。 */
export const SDK_TYPES = { "@vet402/sdk": [join(SDK_DIR, "dist/index.d.ts")] };
export const loadSdk = async () => (await import(pathToFileURL(join(SDK_DIR, "dist/index.js")).href)) as typeof Sdk;

/** root に node_modules を作る。@vet402/sdk は SDK_DIR、ほかはリポの物。 */
export function linkModules(root: string): void {
  const modules = join(root, "node_modules");
  mkdirSync(join(modules, "@vet402"), { recursive: true });
  for (const name of readdirSync(resolve("node_modules"))) if (!name.startsWith(".") && name !== "@vet402") symlinkSync(resolve("node_modules", name), join(modules, name));
  symlinkSync(SDK_DIR, join(modules, "@vet402/sdk"));
}
