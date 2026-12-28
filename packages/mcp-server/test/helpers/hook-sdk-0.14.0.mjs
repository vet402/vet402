import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const root = process.env.VET402_OLD_SDK_ROOT;
if (typeof root !== "string" || root.length === 0) {
  throw new Error("VET402_OLD_SDK_ROOT is required");
}
const indexUrl = pathToFileURL(join(root, "dist", "index.js")).href;

register(`data:text/javascript,${encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier !== "@vet402/sdk") return nextResolve(specifier, context);
  return { url: ${JSON.stringify(indexUrl)}, shortCircuit: true };
}
`)}`);