// 承認ページの署名が、本物の Base の USDC の契約で通るかを eth_call（読むだけの模擬）で確かめる。送金・送信はしない。
// 鍵は毎回使い捨てで作り、残高は 0。残高のある鍵も秘密の値も使わない。
// 使い方: npx tsx scripts/check-approval-on-base.ts [RPC の URL（既定は https://mainnet.base.org）]
import { createPublicClient, encodeAbiParameters, http, keccak256, pad, parseAbi, toHex, type Address, type Hex } from "viem";
import { base } from "viem/chains";
import { generatePrivateKey } from "viem/accounts";
import { APPROVAL_AUTH_VALID_AFTER_LEAD_SEC } from "../src/lib/approve/constants";
import { newEip3009Nonce } from "../src/lib/approve/secrets";
import { buildApprovalTypedData } from "../src/lib/approve/typed-data";
import { canonicalUsdcSignature } from "../src/lib/approve/verify-signature";
import { BASE_USDC } from "../src/lib/observatory/x402-payer";
import { KNOWN_DELEGATES } from "../src/lib/approve/known-delegates";
import { readUsdcAnswer } from "../src/lib/approve/usdc-accepts";
import { metamaskLikeWallet } from "../tests/helpers/metamask-wallet";

const ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)",
]);
const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
/** FiatToken v2.2 の balanceAndBlacklistStates の置き場。違えば「残高を足した模擬」が失敗して分かる。 */
const BALANCE_SLOT = 9n;

async function main() {
  const client = createPublicClient({ chain: base, transport: http(process.argv[2] ?? "https://mainnet.base.org") });
  const block = await client.getBlock();
  console.log(`Base block ${block.number} time ${block.timestamp}, this machine ${Math.floor(Date.now() / 1000)}`);

  const simulate = async (opts: { shiftSec?: number; funded?: boolean; rawV?: boolean; spoil?: boolean }) => {
    const wallet = metamaskLikeWallet({ keys: [generatePrivateKey()], chain: 8453, connected: true });
    const from = wallet.addresses[0] as Address;
    const { message, ...rest } = buildApprovalTypedData({
      from,
      payTo: PAY_TO,
      amount: "10000",
      nonce: newEip3009Nonce(),
      serverTimeSec: Math.floor(Date.now() / 1000) + (opts.shiftSec ?? 0),
    });
    let signature = (await wallet.eth.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify({ ...rest, message })] })) as Hex;
    if (opts.rawV) signature = (signature.slice(0, -2) + (signature.endsWith("1b") ? "00" : "01")) as Hex;
    else signature = canonicalUsdcSignature(signature)!;
    const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [from, BALANCE_SLOT]));
    try {
      await client.simulateContract({
        address: BASE_USDC as Address,
        abi: ABI,
        functionName: "transferWithAuthorization",
        args: [from, PAY_TO, opts.spoil ? 10001n : 10000n, BigInt(message.validAfter), BigInt(message.validBefore), message.nonce as Hex, signature],
        account: "0x0000000000000000000000000000000000000001",
        ...(opts.funded ? { stateOverride: [{ address: BASE_USDC as Address, stateDiff: [{ slot, value: pad(toHex(1_000_000n), { size: 32 }) }] }] } : {}),
      });
      return "ok";
    } catch (error) {
      const text = String((error as { shortMessage?: string }).shortMessage ?? error);
      return text.replace(/\s+/g, " ").slice(0, 200);
    }
  };

  const LEAD = APPROVAL_AUTH_VALID_AFTER_LEAD_SEC;
  const rows: [string, Parameters<typeof simulate>[0], RegExp][] = [
    ["page signature, balance 0", {}, /exceeds balance/],
    ["page signature, balance added in the simulation", { funded: true }, /^ok$/],
    ["control: another amount than the signed one", { funded: true, spoil: true }, /invalid signature/],
    ["control: v written as 0/1", { funded: true, rawV: true }, /invalid signature/],
    ["control: validAfter in the future", { funded: true, shiftSec: LEAD + 300 }, /not yet valid/],
    ["control: validBefore in the past", { funded: true, shiftSec: -LEAD - 300 }, /expired/],
  ];
  // EIP-7702 の委任がある財布。模擬の中だけで、使い捨ての口座に委任のコードと残高を置き、製品と同じ関数で本物の USDC に聞く。
  const askDelegated = async (delegate: string, opts: { funded?: boolean; otherKey?: boolean } = {}) => {
    const wallet = metamaskLikeWallet({ keys: [generatePrivateKey()], chain: 8453, connected: true });
    const other = metamaskLikeWallet({ keys: [generatePrivateKey()], chain: 8453, connected: true });
    const from = wallet.addresses[0] as Address;
    const typed = buildApprovalTypedData({ from, payTo: PAY_TO, amount: "10000", nonce: newEip3009Nonce(), serverTimeSec: Math.floor(Date.now() / 1000) });
    const signer = opts.otherKey ? other : wallet;
    const signature = canonicalUsdcSignature((await signer.eth.request({ method: "eth_signTypedData_v4", params: [signer.addresses[0], JSON.stringify(typed)] })) as string)!;
    const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [from, BALANCE_SLOT]));
    return readUsdcAnswer(typed.message as never, signature, {
      request: client.request as never,
      override: {
        [from]: { code: `0xef0100${delegate.slice(2)}` },
        ...(opts.funded === false ? {} : { [BASE_USDC]: { stateDiff: { [slot]: pad(toHex(1_000_000n), { size: 32 }) } } }),
      },
    });
  };

  let failed = 0;
  const report = (name: string, got: string, pass: boolean) => {
    if (!pass) failed += 1;
    console.log(`${pass ? "PASS" : "FAIL"}  ${name}: ${got}`);
  };
  for (const d of KNOWN_DELEGATES) {
    const code = await client.getCode({ address: d.address });
    const hash = code ? keccak256(code) : "no code";
    report(`${d.name} ${d.version}: the code on Base is the one that was read on ${d.readOn}`, hash, hash === d.baseCodeKeccak256);
    for (const [name, opts, want] of [
      ["its owner's signature", {}, "accepted"],
      ["its owner's signature, balance 0", { funded: false }, "short"],
      ["control: another key's signature", { otherKey: true }, "refused"],
    ] as const) {
      const got = await askDelegated(d.address, opts);
      report(`account delegated to ${d.address}, ${name}`, got, got === want);
    }
  }
  // 対照: ERC-1271 の無い契約（WETH）と、コードの無いアドレスへの委任。
  for (const delegate of ["0x4200000000000000000000000000000000000006", "0x00000000000000000000000000000000000dEaD1"]) {
    const got = await askDelegated(delegate);
    report(`control: account delegated to ${delegate}`, got, got === "refused");
  }
  for (const [name, opts, want] of rows) {
    const got = await simulate(opts);
    const pass = want.test(got);
    report(name, got, pass);
  }
  process.exitCode = failed ? 1 : 0;
}

void main();
