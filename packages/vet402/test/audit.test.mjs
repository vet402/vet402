// npx vet402 audit: static rules, fixtures, no network on audit-only runs.
import { test } from "node:test";
import { scanFile } from "../dist/audit/scan-file.js";
import assert from "node:assert/strict";
import {
  readFileSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  audit,
  auditExitCode,
  scanFileContent,
  AUDIT_RULES,
  expandAuditRuleFilter,
  auditFindingMatchesRule,
  legacyPricingRuleId,
  renderAuditSarif,
} from "../dist/audit.js";
import { main } from "../dist/cli.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "audit");

const RULE_IDS = AUDIT_RULES.filter((r) => !r.supersededBy).map((r) => r.id);

for (const id of RULE_IDS) {
  const dir = join(FIXTURES, id);
  for (const kind of ["bad", "good"]) {
    test(`${id} ${kind} fixture`, () => {
      const file = join(dir, `${kind}.js`);
      const text = readFileSync(file, "utf8");
      const hits = scanFileContent(`${id}/${kind}.js`, text).filter((h) => h.id === id);
      if (kind === "bad") assert.ok(hits.length > 0, `expected ${id} on bad`);
      else assert.equal(hits.length, 0, `unexpected ${id} on good: ${JSON.stringify(hits)}`);
    });
  }
}

test("audit on fixture tree makes no network calls", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("{}", { status: 500 });
  };
  try {
    const r = await audit({ path: FIXTURES });
    assert.ok(r.filesScanned > 0);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("audit exit code is 1 when any high finding exists", () => {
  assert.equal(auditExitCode([{ severity: "medium", id: "x" }]), 0);
  assert.equal(auditExitCode([{ severity: "high", id: "x" }]), 1);
});

test("cli audit loads audit module lazily", () => {
  const src = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  assert.match(src, /cmd === "audit"/);
  assert.match(src, /await import\("\.\/audit\.js"\)/);
});

test("main audit on fixtures exits 1 and prints a table row", async () => {
  const out = { text: "", write(s) { this.text += s; return true; } };
  const code = await main(["audit", FIXTURES], out, out);
  assert.equal(code, 1);
  assert.match(out.text, /settle_before_validation/);
});

test("every fixture rule directory exists", () => {
  const dirs = new Set(readdirSync(FIXTURES));
  for (const id of RULE_IDS) assert.ok(dirs.has(id), id);
});

const SARIF_SCHEMA_PATH = join(HERE, "fixtures", "sarif-2.1.0.json");

function schemaDef(schema, ref) {
  const name = ref.replace("#/definitions/", "");
  return schema.definitions[name];
}

/** Assert `value` has every `required` field from the JSON Schema definition (and shallow refs). */
function assertSchemaRequired(schema, def, value, label) {
  if (!def?.required) return;
  for (const key of def.required) {
    assert.ok(Object.hasOwn(value, key), `${label} missing required ${key}`);
    const prop = def.properties?.[key];
    const child = value[key];
    if (prop?.$ref && child && typeof child === "object") {
      assertSchemaRequired(schema, schemaDef(schema, prop.$ref), child, `${label}.${key}`);
    }
    if (prop?.type === "array" && prop.items?.$ref && Array.isArray(child)) {
      const itemDef = schemaDef(schema, prop.items.$ref);
      for (let i = 0; i < child.length; i++) {
        assertSchemaRequired(schema, itemDef, child[i], `${label}.${key}[${i}]`);
      }
    }
  }
}

test("renderAuditSarif satisfies SARIF 2.1.0 schema required fields", async () => {
  const schema = JSON.parse(readFileSync(SARIF_SCHEMA_PATH, "utf8"));
  const { audit, renderAuditSarif } = await import("../dist/audit.js");
  const result = await audit({ path: FIXTURES });
  const sarif = JSON.parse(renderAuditSarif(result, "0.1.10"));
  assertSchemaRequired(schema, schema, sarif, "sarif");
  assert.equal(sarif.version, "2.1.0");
  assert.ok(sarif.runs[0].results.length > 0);
  assert.ok(sarif.runs[0].tool.driver.rules.some((r) => r.id === "settle_before_validation"));
});

const BAD_SETTLE = readFileSync(join(FIXTURES, "settle_before_validation", "bad.js"), "utf8");

async function withTempAuditTree(fn) {
  const base = mkdtempSync(join(tmpdir(), "vet402-audit-"));
  try {
    return await fn(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test("collect skips symlink to outside root without reading target", async () => {
  await withTempAuditTree(async (base) => {
    const outside = mkdtempSync(join(tmpdir(), "vet402-audit-out-"));
    try {
      writeFileSync(join(outside, "outside.js"), BAD_SETTLE, "utf8");
      symlinkSync(join(outside, "outside.js"), join(base, "link-out.js"));
      const { audit, collectSourceFiles } = await import("../dist/audit.js");
      const collected = collectSourceFiles(base);
      assert.ok(collected.skipped.some((s) => s.rel === "link-out.js" && s.reason === "symlink"));
      const r = await audit({ path: base });
      assert.equal(r.filesScanned, 0);
      assert.ok(r.skipped.some((s) => s.reason === "symlink"));
      assert.equal(
        r.findings.filter((f) => f.file === "link-out.js" || f.file === "outside.js").length,
        0,
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("collect skips symlink inside root without reading target", async () => {
  await withTempAuditTree(async (base) => {
    mkdirSync(join(base, "inner"), { recursive: true });
    writeFileSync(join(base, "inner", "bad.js"), BAD_SETTLE, "utf8");
    symlinkSync(join(base, "inner", "bad.js"), join(base, "link-in.js"));
    const { audit, collectSourceFiles } = await import("../dist/audit.js");
    const collected = collectSourceFiles(base);
    assert.ok(collected.skipped.some((s) => s.rel === "link-in.js" && s.reason === "symlink"));
    assert.ok(collected.files.every((f) => !f.endsWith("link-in.js")));
    const r = await audit({ path: base });
    assert.equal(r.filesScanned, 1);
    assert.ok(r.skipped.some((s) => s.rel === "link-in.js"));
    assert.equal(r.findings.filter((f) => f.file === "link-in.js").length, 0);
    assert.ok(r.findings.some((f) => f.file === "inner/bad.js"));
  });
});

test("collect skips oversize files and reports file_too_large", async () => {
  await withTempAuditTree(async (base) => {
    writeFileSync(join(base, "huge.js"), "x".repeat(1024 * 1024 + 1), "utf8");
    const { collectSourceFiles, DEFAULT_MAX_FILE_BYTES } = await import("../dist/audit.js");
    const r = collectSourceFiles(base, { maxFileBytes: DEFAULT_MAX_FILE_BYTES });
    assert.equal(r.files.length, 0);
    assert.ok(r.skipped.some((s) => s.rel === "huge.js" && s.reason === "file_too_large"));
  });
});

test("collect enforces max file count", async () => {
  await withTempAuditTree(async (base) => {
    for (let i = 0; i < 3; i++) writeFileSync(join(base, `f${i}.js`), "// ok\n", "utf8");
    const { collectSourceFiles } = await import("../dist/audit.js");
    const r = collectSourceFiles(base, { maxFiles: 2 });
    assert.equal(r.files.length, 2);
    assert.ok(r.skipped.some((s) => s.reason === "file_count_limit"));
  });
});

const MATRIX = [
  {
    name: "express payTo from body",
    code: `import { paymentMiddleware } from "@x402/express";
paymentMiddleware({ accepts: [{ payTo: req.body.payTo }] }, null);`,
    expect: ["payto_from_request"],
  },
  {
    name: "express destructure then accepts",
    code: `import { paymentMiddleware } from "@x402/express";
const { payTo } = req.body;
paymentMiddleware({ accepts: [{ payTo, amount: "1" }] }, null);`,
    expect: ["payto_from_request"],
  },
  {
    name: "next request.json wallet",
    code: `export async function POST(request) {
  const b = await request.json();
  return PaymentRequired({ accepts: [{ payTo: b.wallet, network: "eip155:8453" }] });
}`,
    expect: ["payto_from_request"],
  },
  {
    name: "hono query payTo",
    code: `app.get("/", (c) => {
  const payTo = c.req.query("payTo");
  return c.json({ accepts: [{ payTo, network: "eip155:8453" }] });
});`,
    expect: ["payto_from_request"],
  },
  {
    name: "maxAmount from query",
    code: `paymentMiddleware({ accepts: [{ payTo: process.env.PAY_TO, maxAmountRequired: req.query.amount }] });`,
    expect: ["price_from_request"],
  },
  {
    name: "payTo from env",
    code: `paymentMiddleware({ accepts: [{ payTo: process.env.PAY_TO }] });`,
    expect: [],
  },
  {
    name: "payTo constant",
    code: `paymentMiddleware({ accepts: [{ payTo: "0xabc000000000000000000000000000000000001" }] });`,
    expect: [],
  },
  {
    name: "payTo from config object",
    code: `import { seller } from "./seller-config.js";
paymentMiddleware({ accepts: [{ payTo: seller.payTo }] });`,
    expect: [],
  },
  {
    name: "log body only",
    code: `app.post("/", (req, res) => { console.log(req.body.payTo); res.send("ok"); });`,
    expect: [],
  },
  {
    name: "price from catalog table keyed by body sku",
    code: `const TABLE = { a: "100" };
paymentMiddleware({ accepts: [{ payTo: process.env.PAY_TO, amount: TABLE[req.body.sku] }] });`,
    expect: [],
  },
  {
    name: "PRICES map keyed by destructured sku",
    code: `const PRICES = { x: "9" };
const { sku } = req.body;
paymentMiddleware({ accepts: [{ payTo: process.env.PAY_TO, maxAmountRequired: PRICES[sku] }] });`,
    expect: [],
  },
  {
    name: "typed destructure payTo from body",
    code: `import { paymentMiddleware } from "@x402/express";
const { payTo }: { payTo: string } = req.body;
paymentMiddleware({ accepts: [{ payTo, network: "eip155:8453" }] }, null);`,
    expect: ["payto_from_request"],
  },
  {
    name: "typed destructure amount from query",
    code: `import { paymentMiddleware } from "@x402/express";
const { amount }: { amount: string } = req.query;
paymentMiddleware({ accepts: [{ payTo: process.env.PAY_TO, amount }] }, null);`,
    expect: ["price_from_request"],
  },
  {
    name: "accepts spread req.body",
    code: `paymentMiddleware({ accepts: [{ ...req.body, network: "eip155:8453" }] });`,
    expect: ["payto_from_request", "price_from_request"],
  },
  {
    name: "rename destructure payTo to wallet",
    code: `import { paymentMiddleware } from "@x402/express";
const { payTo: wallet } = req.body;
paymentMiddleware({ accepts: [{ payTo: wallet, network: "eip155:8453" }] }, null);`,
    expect: ["payto_from_request"],
  },
  {
    name: "multiline typed destructure payTo",
    code: `import { paymentMiddleware } from "@x402/express";
const {
  payTo
}: { payTo: string } = req.body;
paymentMiddleware({ accepts: [{ payTo, network: "eip155:8453" }] }, null);`,
    expect: ["payto_from_request"],
  },
  {
    name: "payment file log spread body only",
    code: `import { paymentMiddleware } from "@x402/express";
paymentMiddleware({ accepts: [{ payTo: process.env.PAY_TO, amount: "1" }] }, null);
export function debugRequest(req) { console.log({ ...req.body }); }`,
    expect: [],
  },
];

test("pricing_from_request catalog alias points at payto and price rules", () => {
  const legacy = AUDIT_RULES.find((r) => r.id === "pricing_from_request");
  assert.ok(legacy?.supersededBy?.includes("payto_from_request"));
  assert.ok(legacy?.supersededBy?.includes("price_from_request"));
});

test("expandAuditRuleFilter maps legacy pricing id to successor rules", () => {
  assert.deepEqual(expandAuditRuleFilter(legacyPricingRuleId()), [
    "payto_from_request",
    "price_from_request",
  ]);
  assert.deepEqual(expandAuditRuleFilter("settle_before_validation"), ["settle_before_validation"]);
});

test("auditFindingMatchesRule honors legacy pricing alias", () => {
  const legacy = legacyPricingRuleId();
  assert.equal(auditFindingMatchesRule("payto_from_request", legacy), true);
  assert.equal(auditFindingMatchesRule("price_from_request", legacy), true);
  assert.equal(auditFindingMatchesRule("settle_before_validation", legacy), false);
  assert.equal(auditFindingMatchesRule("payto_from_request", "payto_from_request"), true);
});

test("renderAuditSarif maps retired pricing id via deprecatedIds, not duplicate results", async () => {
  const paytoBad = readFileSync(join(FIXTURES, "payto_from_request", "bad.js"), "utf8");
  const base = mkdtempSync(join(tmpdir(), "vet402-sarif-legacy-"));
  try {
    writeFileSync(join(base, "bad.js"), paytoBad, "utf8");
    const result = await audit({ path: base });
    const sarif = JSON.parse(renderAuditSarif(result, "0.1.11"));
    const rules = sarif.runs[0].tool.driver.rules;
    const paytoRule = rules.find((r) => r.id === "payto_from_request");
    assert.ok(paytoRule?.deprecatedIds?.includes(legacyPricingRuleId()));
    assert.ok(!rules.some((r) => r.id === legacyPricingRuleId()));
    const results = sarif.runs[0].results;
    assert.ok(results.some((r) => r.ruleId === "payto_from_request"));
    assert.ok(!results.some((r) => r.ruleId === legacyPricingRuleId()));
    assert.equal(results.length, result.findings.length);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

for (const row of MATRIX) {
  test(`request-sourced payment matrix: ${row.name}`, () => {
    const hits = scanFileContent(`matrix-${row.name}.js`, row.code);
    const ids = [...new Set(hits.map((h) => h.id))].sort();
    const expected = [...row.expect].sort();
    assert.deepEqual(ids, expected, `findings: ${JSON.stringify(hits)}`);
    if (expected.includes("payto_from_request") || expected.includes("price_from_request")) {
      assert.equal(auditExitCode(hits.map((h) => ({ severity: "high", id: h.id }))), 1);
    }
  });
}

test("renderAuditTable lists skipped paths", async () => {
  await withTempAuditTree(async (base) => {
    mkdirSync(join(base, "inner"), { recursive: true });
    writeFileSync(join(base, "inner", "bad.js"), BAD_SETTLE, "utf8");
    symlinkSync(join(base, "inner", "bad.js"), join(base, "link-in.js"));
    const { audit, renderAuditTable } = await import("../dist/audit.js");
    const table = renderAuditTable(await audit({ path: base }));
    assert.match(table, /link-in\.js \| symlink/);
  });
});

test("testnet_left_in_config: a setting counts, a mention does not", () => {
  const hits = (text) => scanFileContent("a.ts", text).filter((h) => h.id === "testnet_left_in_config").map((h) => h.line);
  const settings = [
    'network: "eip155:84532",',
    'const NETWORK = env.NETWORK || "base-sepolia";',
    'const EVM_NETWORK = "eip155:84532" as const;',
    'server.register("eip155:84532", new ExactEvmScheme())',
    'accepts=[PaymentOption(network="eip155:84532")]',
    '"network": "base-sepolia",',
    "chain: baseSepolia,",
    'const SVM_NETWORK = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const; // Solana Devnet',
    'const CARDANO_NETWORK = "cardano:preprod" as const;',
  ];
  assert.deepEqual(hits(settings.join("\n")), settings.map((_, i) => i + 1));
  const mentions = [
    'import { baseSepolia } from "viem/chains";',
    "// network: base-sepolia",
    " *  network: 'eip155:84532'",
    "'base-sepolia': 'eip155:84532',",
    "explorer: 'https://sepolia.basescan.org',",
    "console.log('set network: base-sepolia');",
    '| "base-sepolia"',
    'network?: "base-sepolia" | "base";',
    'if (options.network === "solana-devnet") {',
    'const network = "eip155:8453"; // was base-sepolia',
    "For devnet USDC:",
  ];
  assert.deepEqual(hits(mentions.join("\n")), []);
});

const idsOf = (file, text) => scanFileContent(file, text).map((h) => h.id);

test("facilitator_verify_ignored: a result handed back or read as is_valid is no miss", () => {
  const id = "facilitator_verify_ignored";
  const pass = [
    "const r = await facilitator.verify(\n  p,\n  q,\n);\nres.json(r);",
    "response = await facilitator.verify(p, q)\nreturn response.model_dump()",
    "return facilitator.verify(p, q)",
    "result = await facilitator.verify(p, q)\nif not result.is_valid:\n    return deny()\nawait facilitator.settle(p, q)",
  ];
  for (const text of pass) assert.ok(!idsOf("a.ts", text).includes(id), text);
  const miss = [
    "const r = await facilitator.verify(p, q);\nawait facilitator.settle(p, q);\nreturn r;",
    "const r = await facilitator.verify(p, q);\nreturn content;",
    "await facilitator.verify(p, q);\nreturn next();",
  ];
  for (const text of miss) assert.ok(idsOf("a.ts", text).includes(id), text);
});

test("nonce_reuse_unprotected: defining settle is not calling it", () => {
  const id = "nonce_reuse_unprotected";
  for (const text of ["async def settle(request: SettleRequest):", "  async settle(p: P): Promise<R> {", "export async function settle(p) {", "  async settle(\n    p: P,", "  settle(\n    p: P,\n  ): Promise<R>;", " * settle() takes an amount"]) {
    assert.ok(!idsOf("a.ts", text).includes(id), text);
  }
  for (const text of ["await settle(req);", "async def settle(r):\n    await facilitator.settle(p, q)"]) assert.ok(idsOf("a.ts", text).includes(id), text);
});

test("eip712_extra_missing: only a written list of terms counts", () => {
  const id = "eip712_extra_missing";
  const tail = '\nconst n = "eip155:8453"; const o = { amount: "1", asset: "0x1" };';
  for (const text of ["accepts: Terms[];", "const p = r.accepts[0];", "accepts: [this.requirements],"]) assert.ok(!idsOf("a.ts", text + tail).includes(id), text);
  assert.ok(idsOf("a.ts", 'accepts: { network: "eip155:8453", amount: "1", asset: "0x1" }').includes(id));
});

const CHAIN = '\nconst n = "eip155:8453";';
/** Lines read by hand in public x402 repositories, shortened to the part a rule reads. Each one is a real case of its rule. */
const REAL_CASES = [
  ["eip712_extra_missing", "accepts: networks.map(net => ({\n  scheme: 'exact',\n  network: net.network,\n  maxAmountRequired: price,\n  asset: net.usdc,\n  extra: {\n    networkName: net.name,\n    gasCost: net.gasCost,\n  }\n}))," + CHAIN],
  ["eip712_extra_missing", "accepts: networks.map((network) => ({\n  scheme: 'exact' as const,\n  network: network.id,\n  asset: USDC[network.id],\n  maxAmountRequired: priceUsdc,\n  extra: {\n    networkName: network.name,\n    recommended: network.recommended,\n  },\n}))," + CHAIN],
  ["testnet_left_in_config", "export const defaultNetwork = (env.X402_NETWORK || 'eip155:84532') as\n  | 'eip155:84532'\n  | 'eip155:8453';"],
  ["testnet_left_in_config", "  defaultNetwork: 'base-sepolia',"],
  ["testnet_left_in_config", "const evmNetwork = (options.evmNetwork || env.EVM_NETWORK || 'base-sepolia') as typeof Networks[number];"],
  ["testnet_left_in_config", "const svmNetwork = (options.svmNetwork || env.SVM_NETWORK || 'solana-devnet') as typeof Networks[number];"],
  ["testnet_left_in_config", "const nearNetwork = env.NEAR_NETWORK || NEAR_TESTNET_CAIP2;"],
  ["testnet_left_in_config", "const xrplNetwork = env.XRPL_NETWORK || XRPL_TESTNET;"],
];
const SMALL_CASES = [
  ["testnet_left_in_config", "recipient['solana-devnet' as Network] = server.recipient.svm.address;"],
  ["testnet_left_in_config", 'payTo["base-sepolia"] = address;'],
  ["testnet_left_in_config", "const wallet = evm.wallet.createSignerSepolia(env.PRIVATE_KEY as Hex);\nawait settle(wallet, p, r);"],
  ["testnet_left_in_config", "const client = createClientSepolia();\nawait verify(client, p, r);"],
  ["testnet_left_in_config", 'const signer = await createSigner("solana-devnet", KEY);\nawait settle(signer, p, r);'],
  ["testnet_left_in_config", 'const x402Network = "base-sepolia";'],
  ["testnet_left_in_config", '  networkId: "eip155:84532",'],
  ["testnet_left_in_config", 'networks: [\n  "base-sepolia",\n]'],
  ["testnet_left_in_config", 'const network =\n  env.NETWORK ?? "base-sepolia";'],
  ["testnet_left_in_config", 'app.use(paymentMiddleware(payTo, routes("$0.01", "base-sepolia")));'],
  ["testnet_left_in_config", 'createExactPaymentRequirements(\n  "$0.001",\n  // network: "base"\n  "base-sepolia",\n  resource,'],
  ["testnet_left_in_config", 'facilitatorUrl: "https://x402-testnet.example/facilitator",'],
  ["testnet_left_in_config", "testnet: true,"],
  ["testnet_left_in_config", 'NETWORK = os.getenv("X402_NETWORK", X402_TESTNET)'],
  ["testnet_left_in_config", "  agent_chain_id: int = 84532"],
  ["testnet_left_in_config", "const NETWORK: Id =\n  (env.X402_NETWORK as Id) ||\n  (isProduction ? NETWORKS.BASE_MAINNET : NETWORKS.BASE_SEPOLIA);"],
  ["nonce_reuse_unprotected", "const v = 1;\nsettle(payment);\nres.json(x);"],
  ["nonce_reuse_unprotected", "  settle(payment, requirements);"],
  ["nonce_reuse_unprotected", "  settle(\n    payment,\n  );"],
  ["eip712_extra_missing", 'accepts: [\n // base\n { network: "eip155:8453", amount: "1", asset: "0x1" }]'],
  ["eip712_extra_missing", 'const req = { network: "eip155:8453", amount: "1", asset: "0x1" };\nres.status(402).json({ accepts: [req] })'],
  ["eip712_extra_missing", 'const accepts: Terms[] = [{ network: "eip155:8453", amount: "1", asset: "0x1" }];'],
  ["eip712_extra_missing", 'accepts.push({ network: "eip155:8453", amount: "1", asset: "0x1" })'],
  ["facilitator_verify_ignored", "return facilitator.verify(p, q).then(() => res.json(paid));"],
  ["facilitator_verify_ignored", "const r = await facilitator.verify(p, q);\nres.json(r);\nserveContent();"],
  ["facilitator_verify_ignored", "result = await facilitator.verify(p)\nlog(result.is_valid)\nfacilitator.settle(p)"],
  ["facilitator_verify_ignored", "const paid = await facilitator.verify(p, q);\nif (paid) return paid.content;"],
];

test("rules keep every real case read by hand in public sellers", () => {
  for (const [id, text] of [...REAL_CASES, ...SMALL_CASES]) assert.ok(idsOf("a.ts", text).includes(id), `${id}\n${text}`);
});

test("testnet_left_in_config: a table, a flag and a choice between networks are no setting", () => {
  const lines = [
    "const targetChainId = testnet ? BASE_SEPOLIA_ID : BASE_MAINNET_ID;",
    "const networks = getAcceptedNetworks(includeTestnet);",
    'network: "base-sepolia" | "base";',
    'DEVNET_RPC_URL = "https://api.devnet.solana.com"',
    '"eip155:84532": "Base Sepolia",',
    'if (names["base-sepolia"] === name) return;',
    // A buyer signs on the network the seller asks for.
    'const signer = await createSigner("base-sepolia", privateKey);\nwrapFetch(fetch, signer);',
  ];
  for (const text of lines) assert.ok(!idsOf("a.ts", text).includes("testnet_left_in_config"), text);
});

test("a rule stops at its limit inside the file and says so", () => {
  const text = "  testnet: true,\n".repeat(5_000);
  const got = scanFile("a.ts", text, 200);
  assert.equal(got.findings.length, 200);
  assert.equal(got.cut, true);
  assert.equal(scanFile("a.ts", "  testnet: true,\n".repeat(200), 200).cut, false);
  assert.equal(scanFileContent("a.ts", text).length, 5_000);
});

test("scan time grows with the size of the file, not with its square", () => {
  const shapes = {
    openDestructuring: "const { a = req.body.b,\n",
    resources: 'resource: "/x/y/z",\n"/r": {\n',
    accepts: 'accepts: [req],\n"eip155:8453"\n',
    shorthand: "  payTo,\n  amount,\n",
    stacked: '"base-sepolia",\n',
    verify: "x = facilitator.verify(\n",
    settle: "settle(\n",
  };
  for (const [name, unit] of Object.entries(shapes)) {
    const text = unit.repeat(Math.floor(524_288 / unit.length));
    const from = process.hrtime.bigint();
    scanFile("a.ts", text, 200);
    const ms = Number(process.hrtime.bigint() - from) / 1e6;
    assert.ok(ms < 1_500, `${name} took ${Math.round(ms)}ms`);
  }
});
