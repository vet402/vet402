import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const realSdk = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../../../sdk/dist/index.js")).href;

const stub = `
const real = await import(${JSON.stringify(realSdk)});
export const payOrRefuse = real.payOrRefuse;
export const safePay = real.safePay;
export const parseSpendLedgerFile = real.parseSpendLedgerFile;
export const BASE_USDC = real.BASE_USDC;
export const ledgerTestnetForNetwork = real.ledgerTestnetForNetwork;
export const createFileSpendLedger = undefined;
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