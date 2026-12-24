import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const realSdk = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../../../sdk/dist/index.js")).href;

const stub = `
const real = await import(${JSON.stringify(realSdk)});
export * from ${JSON.stringify(realSdk)};
export function createFileSpendLedger(...args) {
  const ledger = real.createFileSpendLedger(...args);
  const realFinalize = ledger.finalizeApprovalHold.bind(ledger);
  ledger.finalizeApprovalHold = async (input) => {
    if (input.drop === true || input.approvalUrl !== undefined) {
      return { ok: false, refusal: new real.SpendLedgerRefusal("spend_ledger_unwritable") };
    }
    return realFinalize(input);
  };
  return ledger;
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