import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { presign, parsePresignResponse, DEFAULT_ORIGIN } from "./presign.ts";
import { warningFor, withExtraWarningLines, type WarningModel } from "./warning.ts";
import { fetchPolicyIntent, policyNetworkLines } from "./policy.ts";

function printWarning(model: WarningModel): void {
  const bar = "=".repeat(56);
  console.log(bar);
  console.log(`[${model.level.toUpperCase()}] ${model.title}`);
  console.log(bar);
  for (const line of model.lines) console.log(line);
  for (const block of model.perAccept) {
    console.log(`-- accept ${block.index} --`);
    for (const line of block.lines) console.log(line);
  }
  console.log(bar);
  console.log("This demo does not sign or pay.");
}

async function load402FromUrl(resourceUrl: string, fetchFn: typeof fetch): Promise<unknown> {
  const res = await fetchFn(resourceUrl, { method: "GET" });
  if (res.status !== 402) {
    console.error(`Expected HTTP 402 from ${resourceUrl}, got ${res.status}.`);
    process.exit(1);
  }
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    console.error("The 402 body was not JSON.");
    process.exit(1);
  }
}

function load402FromFile(path: string): unknown {
  const text = readFileSync(path, "utf8");
  return JSON.parse(text) as unknown;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      file: { type: "string" },
      origin: { type: "string", default: DEFAULT_ORIGIN },
      "skip-policy": { type: "boolean", default: false },
    },
  });

  if (values.url && values.file) {
    console.error("Use either --url or --file, not both.");
    process.exit(1);
  }
  if (!values.url && !values.file) {
    console.error("Usage: npx tsx src/cli.ts --url <seller https URL> | --file <402.json>");
    process.exit(1);
  }

  const fetchFn = fetch;
  const origin = values.origin ?? DEFAULT_ORIGIN;
  let challenge: unknown;
  let presignBody: unknown;

  if (values.file) {
    challenge = load402FromFile(values.file);
    presignBody = challenge;
  } else {
    const resourceUrl = values.url!;
    challenge = await load402FromUrl(resourceUrl, fetchFn);
    presignBody = { challenge, url: resourceUrl, method: "GET" };
  }

  const response = await presign(presignBody, { fetch: fetchFn, origin });
  let model = warningFor(response);

  if (!values["skip-policy"]) {
    try {
      const intent = await fetchPolicyIntent(fetchFn, origin);
      const accepts = parsePresignResponse(response)?.accepts ?? [];
      const policyLines = policyNetworkLines(accepts, intent);
      model = withExtraWarningLines(model, policyLines);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      model = withExtraWarningLines(model, [`vet402 could not load intent.json (${msg}).`]);
    }
  }

  printWarning(model);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});