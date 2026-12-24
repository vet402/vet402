import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const realSdk = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../../../sdk/dist/index.js")).href;

const stub = `
const real = await import(${JSON.stringify(realSdk)});
let openCalls = 0;
export const payOrRefuse = real.payOrRefuse;
export const safePay = real.safePay;
export const parseSpendLedgerFile = real.parseSpendLedgerFile;
export function createFileSpendLedger(...args) {
  openCalls += 1;
  if (openCalls === 1) throw new Error("simulated_ledger_open_fail");
  return real.createFileSpendLedger(...args);
}
`;

register(`data:text/javascript,${encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier !== "@vet402/sdk") return nextResolve(specifier, context);
  return {
    url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}),
    shortCircuit: true,
  };
}
`)}`);