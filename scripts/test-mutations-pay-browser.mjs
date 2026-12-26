#!/usr/bin/env node
/**
 * pay-browser mutation tests (7). Run through heavy_slot.py in CI-sized environments.
 *
 *   python3 /Users/takeshi/Takeshi_Automation/scripts/heavy_slot.py run -- \
 *     env -u DATABASE_URL npx tsx --test tests/pay-browser.test.ts && \
 *     node scripts/test-mutations-pay-browser.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_FILES = ["tests/pay-browser.test.ts", "tests/priority-retest.test.ts"];

const MUTATIONS = [
  {
    id: "PB01",
    file: "src/lib/paid-check/base-core.ts",
    find: "return signatureRefusal(pl.authorization, pl.signature);",
    replace: 'return "signature_does_not_match_from"; /* MUTATION PB01 */',
  },
  {
    id: "PB02",
    file: "src/lib/paid-check/handler.ts",
    find: "return await payment402(request, rh, await signatureRefusal(pl.authorization, pl.signature));",
    replace:
      'return await payment402(request, rh, "signature_does_not_match_from"); /* MUTATION PB02 */',
  },
  {
    id: "PB03",
    file: "src/lib/observatory/priority-retest-intake.ts",
    find: "return payment402(resourceUrl, base.payTo, rate, await signatureRefusal(pl.authorization, pl.signature));",
    replace:
      'return payment402(resourceUrl, base.payTo, rate, "signature_does_not_match_from"); /* MUTATION PB03 */',
  },
  {
    id: "PB04",
    file: "src/lib/api/paid-cors.ts",
    find: "if (existing) add(existing);\n  add(PAID_CORS_ALWAYS_EXPOSE);",
    replace: "if (existing) return existing; /* MUTATION PB04 */\n  add(PAID_CORS_ALWAYS_EXPOSE);",
  },
  {
    id: "PB05",
    file: "src/lib/api/paid-cors.ts",
    find: "export function applyPaidCors(response: Response): Response {",
    replace:
      "export function applyPaidCors(response: Response): Response {\n  if (response.status === 429) return response; /* MUTATION PB05 */",
  },
  {
    id: "PB06",
    file: "src/lib/api/paid-cors.ts",
    find: "export function paidCorsOptionsResponse(allowMethods: string): Response {\n",
    replace:
      "export function paidCorsOptionsResponse(allowMethods: string): Response {\n  void import(\"@/lib/api/public-route\").then((m) => m.publicRateLimit(new NextRequest(\"https://vet402.com/api/v1/paid/check\"), \"pay-browser-options\", 1, 60_000)); /* MUTATION PB06 */\n",
  },
  {
    id: "PB07",
    file: "src/app/api/v1/billing/pro/usdc/route.ts",
    find: `import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { handleProUsdc } from "@/lib/billing/pro-usdc-handler";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  return handleProUsdc(request);
}`,
    replace: `import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { applyPaidCors } from "@/lib/api/paid-cors";
import { handleProUsdc } from "@/lib/billing/pro-usdc-handler";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  return applyPaidCors(await handleProUsdc(request)); /* MUTATION PB07 */
}`,
  },
];

async function readText(path) {
  return readFile(join(ROOT, path), "utf8");
}

async function writeText(path, text) {
  await writeFile(join(ROOT, path), text, "utf8");
}

function runTest() {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["tsx", "--test", ...TEST_FILES], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: undefined },
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

for (const mut of MUTATIONS) {
  const original = await readText(mut.file);
  if (!original.includes(mut.find)) {
    console.error(`mutation ${mut.id}: anchor not found in ${mut.file}`);
    process.exit(2);
  }
  const mutated = original.replace(mut.find, mut.replace);
  await writeText(mut.file, mutated);
  const code = await runTest();
  await writeText(mut.file, original);
  if (code === 0) {
    console.error(`mutation ${mut.id}: tests still passed (survived)`);
    process.exit(1);
  }
  console.log(`mutation ${mut.id}: killed (exit ${code})`);
}

console.log(`all ${MUTATIONS.length} mutations killed`);