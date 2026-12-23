// check_github_repo を遅くするために書かれたファイル（J3 の点検 2 回目・高1）。規則ごとの最悪の形と、点検役が見つけた形。
// 値は 1 ファイルの中身。lockfile は LOCKFILES。
const fill = (unit: string, chars: number) => unit.repeat(Math.max(1, Math.floor(chars / unit.length)));
/** Lines of just under 2,000 characters, the longest a rule reads. */
const long = (head: string, unit: string, chars: number, tail = "") => fill(`${head}${fill(unit, 1_990 - head.length - tail.length)}${tail}\n`, chars);

export const SLOW_SOURCES: Record<string, (chars: number) => string> = {
  // The shapes of the review: braces and colons joined over 58 lines.
  joined_destructuring: (n) => `// x402 accepts\n${fill(`const {}\n${`${fill("{}:a", 560)}\n`.repeat(58)}`, n)}`,
  one_line_destructuring: (n) => `// x402 accepts\nconst {${fill("}:a", n)}\n`,
  many_destructurings: (n) => `// x402 accepts\n${long("", "const {}:a", n)}`,
  short_destructurings: (n) => `// x402 accepts\n${fill(`const {${"\n}: a".repeat(50)}\n`, n)}`,
  settle_before_validation: (n) => `// x402\n${fill("settle(\n", n)}`,
  eip712_spaces: (n) => `// eip155: x402\n${fill(`accepts: a.map(${" ".repeat(2_400)}x\n`, n)}`,
  eip712_extra: (n) => `// eip155: x402\n${fill(`accepts: [{ amount: 1, ${"extra:{".repeat(170)}${"name ".repeat(240)}\n`, n)}`,
  eip712_by_name: (n) => `// eip155: x402\n${Array.from({ length: 40 }, (_, i) => `accepts: [t${i}]\n`).join("")}${fill(`t1${" ".repeat(60)}\n`, n)}`,
  nonce_reuse: (n) => `// x402\n${long("settle():a", " ", n, "{")}`,
  resource_not_bound: (n) => `// x402\nres.status( 402)\n${long("status", " ", n)}`,
  body_before_gate: (n) => `// x402\n${long("res.json(", "/", n)}paymentMiddleware(\n`,
  tainted_values: (n) => `// x402 accepts\nconst amount = req.body.a\n${long("amount: ", "Number(", n)}`,
  tainted_spread: (n) => `// x402 accepts: [\n${fill("...req.body\n", n)}`,
  ignore_comments: (n) => `// x402 accepts\n${long("", "/", n)}`,
  testnet_fallback: (n) => `// sepolia x402\n${long("sepolia", " || a", n)}`,
  testnet_rpc: (n) => `// sepolia x402\n${long("sepolia ", "rpc: 'https://", n)}`,
  testnet_env: (n) => `// sepolia x402\n${long("sepolia getenv('", "NETWORK", n)}`,
  testnet_look_back: (n) => `// sepolia x402\n${fill("'sepolia',\n", n)}`,
  post_input: (n) => `// x402 paymentMiddleware\napp.post(\n${long("app.post(", " ", n)}`,
  resource_url: (n) => `// x402\n'/${"/".repeat(2_000)}': {\n${fill(`resource: '${"/".repeat(2_000)}a'\n`, n)}`,
  verify_names: (n) => `// x402\n${fill(`${"$".repeat(290)}.verify(\n`, n)}`,
  verify_results: (n) => `// x402\n${fill(`r = x.verify(\nres.json(r${" ".repeat(1_900)}x\n`, n)}`,
  verify_blank_lines: (n) => `// x402\nr = x.verify(\nreturn r\n${fill("r = x.verify(\nreturn r\n\n\n\n", n)}`,
  settle_failure: (n) => `// x402\n${fill("catch (e) settle\n", n)}`,
  amount_digits: (n) => `// x402\n${long("amount: '", "1", n)}`,
  empty_lines: (n) => `// x402 accepts sepolia eip155: settle( .verify(\n${fill("\n", n)}`,
  many_matches: (n) => `// x402\n${fill("  testnet: true,\n", n)}`,
};

export const SLOW_LOCKFILES: Record<string, (bytes: number) => { name: string; text: string }> = {
  npm_many: (n) => ({ name: "package-lock.json", text: `{"lockfileVersion":3,"packages":{${Array.from({ length: Math.floor(n / 48) }, (_, i) => `"node_modules/a${i}":{"version":"1.0.${i % 9}"}`).join(",").slice(0, n - 60).replace(/,?[^,]*$/, "")}}}` }),
  npm_deep: (n) => ({ name: "package-lock.json", text: `{"dependencies":${'{"a":{"dependencies":'.repeat(Math.floor(n / 24))}{}${"}}".repeat(Math.floor(n / 24))}}` }),
  pnpm: (n) => ({ name: "pnpm-lock.yaml", text: `lockfileVersion: 9\npackages:\n${fill("  x402@1.0.0:\n", n - 40)}` }),
  pnpm_spaces: (n) => ({ name: "pnpm-lock.yaml", text: `lockfileVersion: 9\nimporters:\n${fill(`${" ".repeat(3_000)}a\n`, n - 40)}` }),
  yarn: (n) => ({ name: "yarn.lock", text: `# yarn lockfile v1\n${fill('x402@1:\n  version "1.0.0"\n', n - 40)}` }),
  uv: (n) => ({ name: "uv.lock", text: fill('[[package]]\nname = "x402"\nversion = "1.0.0"\n', n) }),
};
