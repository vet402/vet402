// 財布に署名を頼む画面が、チェーンの切り替えか EIP712Domain を忘れたら落とす（2026-12-22 と 12-23 に別々の画面で同じ穴が出た）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// 財布を探す部品。画面ではない。
const HELPERS = ["src/lib/wallet/eip1193.ts", "src/lib/wallet/use-browser-wallets.ts"];
/** 1つの財布しか見ない読み方。拡張が2つ以上ある人は、ここで選べずに行き止まりになる（2026-12-23 の独立点検 中1）。 */
const ONE_WALLET = /\bbrowserEthProvider\s*\(|\bwindow\b[^;\n]*\.ethereum\b/;
const WALLET = /\buseBrowserWallets\s*\(|\bbrowserEthProvider\s*\(|\bwindow\b[^;\n]*\.ethereum\b|\beip6963:/;
const SIGNS = /\beth_signTypedData|\bethSignTypedDataV4\b|\bpersonal_sign\b|\beth_sendTransaction\b/;
const SWITCHES = /await\s+(ethEnsureChain|ethSwitchChain)\s*\(/;

const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** 画面1つ分の穴。`imported` は、その画面が直接 import する src のファイルの中身。 */
export function walletPageProblems(page: string, imported: string[]): string[] {
  const src = strip(page);
  if (!WALLET.test(src)) return [];
  const all = [src, ...imported.map(strip)];
  if (!all.some((s) => SIGNS.test(s))) return [];
  const out: string[] = [];
  if (!SWITCHES.test(src)) out.push("asks for a signature without moving the wallet to the chain first");
  const usesTypedData = all.some((s) => /\beth_signTypedData|\bethSignTypedDataV4\b/.test(s));
  if (usesTypedData && !all.some((s) => /EIP712Domain/.test(s))) {
    out.push("builds typed data without types.EIP712Domain");
  }
  if (!/\bethWatch\s*\(/.test(src)) out.push("does not follow account changes made in the wallet");
  if (ONE_WALLET.test(src)) out.push("reads one wallet only, so a person with two wallets cannot pick");
  return out;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

function importsOf(src: string): string[] {
  return [...src.matchAll(/from\s+"@\/([^"]+)"/g)]
    .flatMap((m) => [`src/${m[1]}.ts`, `src/${m[1]}.tsx`])
    .filter((p) => !HELPERS.includes(p) && existsSync(p))
    .map((p) => readFileSync(p, "utf8"));
}

test("every page that asks a wallet for a signature switches the chain, names the domain fields and follows the account", () => {
  const pages: string[] = [];
  for (const file of walk("src")) {
    if (HELPERS.includes(file)) continue;
    const src = readFileSync(file, "utf8");
    if (!WALLET.test(strip(src))) continue;
    pages.push(file);
    assert.deepEqual(walletPageProblems(src, importsOf(src)), [], file);
  }
  // 走査が空振りしていないこと。画面を足したらここにも足す。
  assert.deepEqual(
    pages.sort(),
    [
      "src/app/approve/[id]/ApproveWallet.tsx",
      "src/app/inv/[id]/pay/InvoicePayWallet.tsx",
      "src/app/request/RequestPayment.tsx",
      "src/components/sellers/SellerPlanBrowserPay.tsx",
    ],
  );
});

test("the guard catches a page without the switch, without the domain fields, and one that only mentions them in a comment", () => {
  const bad = `// await ethEnsureChain(eth, 8453) EIP712Domain ethWatch(eth)
    const eth = (window as any).ethereum; await eth.request({ method: "eth_signTypedData_v4", params: [] });`;
  assert.equal(walletPageProblems(bad, []).length, 4);
  const good = `const { wallet } = useBrowserWallets(); const eth = wallet.provider; ethWatch(eth, {}); await ethEnsureChain(eth, 8453);
    await eth.request({ method: "eth_signTypedData_v4", params: [] });`;
  assert.deepEqual(walletPageProblems(good, ["types: { EIP712Domain: [] }"]), []);
  assert.equal(walletPageProblems(good, []).length, 1);
  assert.equal(walletPageProblems(good.replace("useBrowserWallets()", "browserEthProvider()"), ["types: { EIP712Domain: [] }"]).length, 1);
});
