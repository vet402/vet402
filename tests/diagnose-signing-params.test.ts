// issue 439 の 1 つ目: EIP-3009 の exact の提示に、署名に要る欄（maxTimeoutSeconds・extra.name・extra.version）があるか。
// 知らせる（warn）だけで、BLOCK の理由にはしない。
import assert from "node:assert/strict";
import test from "node:test";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { ExactEvmSchemeV1 } from "@x402/evm/exact/v1/client";
import { verifyTypedData } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { publicEnglishFaults, SKIP_SIGNING } from "@/lib/diagnose/copy";
import { howToFix } from "@/lib/diagnose/fix-steps";
import { challengeAcceptsForPay, judgeChallenge, UNSUPPORTED_ASSET_REASON, type DiagnoseBody, type JudgeInput } from "@/lib/diagnose/judge";

const SELLER = "https://seller.example/paid";
const PAY = "0x1111111111111111111111111111111111111111" as const;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const NAMES = { name: "USD Coin", version: "2" };
const SOL = {
  network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  payTo: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k",
  extra: { feePayer: "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd" },
};

const offer = (over: object = {}): Record<string, unknown> => ({ scheme: "exact", network: "eip155:8453", amount: "1000", asset: USDC, payTo: PAY, maxTimeoutSeconds: 60, extra: NAMES, ...over });

function judge(accepts: unknown[], over: Partial<JudgeInput> = {}, version = 2): DiagnoseBody {
  const bodyText = JSON.stringify({ x402Version: version, resource: { url: SELLER }, accepts });
  return judgeChallenge({ requestedUrl: SELLER, method: "GET", httpStatus: 402, headers: new Headers(), bodyText, now: new Date(0), catalog: null, ...over });
}
const signing = (body: DiagnoseBody) => body.checks.find((c) => c.id === "signing_params");

test("Base USDC without extra.name and extra.version: warn, the offer and both fields, and a JSON example", () => {
  const body = judge([offer({ extra: undefined })]);
  const check = signing(body)!;
  assert.equal(check.status, "warn");
  assert.equal(body.verdict, "WARN");
  assert.ok(body.recommended_accept, "the check does not take the offer away");
  assert.match(check.fix, /Offer 1 on Base has no extra\.name, no extra\.version\./);
  assert.match(check.fix, /stops before it signs/);
  assert.doesNotMatch(check.fix, /maxTimeoutSeconds/);
  assert.match(check.fix, /No offer without this problem passed/);
  assert.equal(check.how_to_fix, howToFix("signing_params", "warn"));
  assert.match(check.how_to_fix!, /"maxTimeoutSeconds": 60, "extra": \{ "name": "USD Coin", "version": "2" \}/);
  assert.ok(body.format.why.includes("Signing fields: signing_params, offer 1 on Base"), body.format.why.join("|"));
  assert.match(body.accept_note!, /signing_params found missing or unusable signing fields on the recommended_accept offer/);
});

test("maxTimeoutSeconds missing, 0, negative, a string, null, a fraction or too large: warn", () => {
  for (const value of [undefined, 0, -5, "60", null, 1.5, 1e21]) {
    const check = signing(judge([offer({ maxTimeoutSeconds: value })]))!;
    assert.equal(check.status, "warn", String(value));
    assert.match(check.fix, value === undefined ? /Offer 1 on Base has no maxTimeoutSeconds\./ : /Offer 1 on Base has a maxTimeoutSeconds that is not a usable positive whole number\./);
  }
});

test("one missing field or one unusable field is enough, and it is named", () => {
  assert.match(signing(judge([offer({ extra: { version: "2" } })]))!.fix, /has no extra\.name\./);
  assert.match(signing(judge([offer({ extra: { name: "USD Coin", version: "" } })]))!.fix, /has no extra\.version\./);
  assert.match(signing(judge([offer({ extra: { name: "USD Coin", version: 2 } })]))!.fix, /has no usable text in extra\.version\./);
  assert.match(signing(judge([offer({ extra: { name: 0, version: "2" } })]))!.fix, /has no extra\.name\..*stops before it signs/);
  assert.match(signing(judge([offer({ extra: { name: " ", version: "2" } })]))!.fix, /has no usable text in extra\.name\./);
});

test("all three fields: pass and ALLOW, on v1 and v2, with assetTransferMethod unset, null, eip3009 or a spelling the client signs as EIP-3009", () => {
  for (const version of [1, 2]) {
    for (const method of [undefined, null, "eip3009", "EIP3009", ""]) {
      const body = judge([offer({ extra: { ...NAMES, assetTransferMethod: method } })], {}, version);
      assert.equal(signing(body)?.status, "pass");
      assert.equal(body.verdict, "ALLOW");
      assert.doesNotMatch(body.accept_note!, /signing_params/);
    }
  }
  assert.equal(signing(judge([offer({ network: "base", maxAmountRequired: "1000", extra: undefined })], {}, 1))?.status, "warn", "v1 signs with the same fields");
});

test("Permit2, other transfer methods, upto and Solana offers are not judged", () => {
  const bare = { maxTimeoutSeconds: undefined };
  for (const row of [
    offer({ ...bare, extra: { assetTransferMethod: "permit2" } }),
    offer({ ...bare, extra: { assetTransferMethod: "erc7710" } }),
    offer({ ...bare, extra: { assetTransferMethod: "transaction-proof" } }),
    offer({ ...bare, extra: undefined, scheme: "upto" }),
    offer({ ...bare, ...SOL }),
  ]) {
    const body = judge([row]);
    assert.equal(signing(body), undefined);
    assert.ok(body.not_checked.some((n) => n.id === "signing_params" && n.reason === SKIP_SIGNING));
    assert.equal(body.verdict, "ALLOW", JSON.stringify(row));
  }
});

test("some offers lack fields: the text names them and the offers that are left", () => {
  const body = judge([offer({ extra: undefined }), offer({ amount: "2000" }), offer({ ...SOL, amount: "3000" }), offer({ amount: "0.1" })]);
  const check = signing(body)!;
  assert.match(check.fix, /Offer 1 on Base has no extra\.name/);
  assert.doesNotMatch(check.fix, /Offer 2 on Base has|Offer 3|Offer 4/);
  assert.match(check.fix, /passed the checks a recommendation needs: offer 2 on Base, offer 3 on Solana\./);
  assert.deepEqual(body.format.why.filter((w) => w.includes("signing_params")), ["Signing fields: signing_params, offer 1 on Base"]);
  const cheapestIsFine = judge([offer({ amount: "9000", extra: undefined }), offer()]);
  assert.equal(cheapestIsFine.verdict, "WARN");
  assert.doesNotMatch(cheapestIsFine.accept_note!, /signing_params/);
});

test("with network, accept_note speaks of the offer shown on that network", () => {
  const rows = [offer({ extra: undefined }), offer({ ...SOL, amount: "3000" })];
  assert.match(judge(rows, { network: "eip155:8453" }).accept_note!, /signing_params found/);
  assert.doesNotMatch(judge(rows, { network: SOL.network }).accept_note!, /signing_params found/);
});

test("the check never turns a verdict into BLOCK, also for an asset vet402 reads and does not purchase", () => {
  const polygon = { network: "eip155:137", asset: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" };
  const whole = judge([offer(polygon)]);
  const bare = judge([offer({ ...polygon, extra: undefined, maxTimeoutSeconds: undefined })]);
  assert.equal(signing(bare)?.status, "warn");
  assert.deepEqual([whole.verdict, bare.verdict], ["WARN", "WARN"]);
  assert.deepEqual(bare.reason_codes, [UNSUPPORTED_ASSET_REASON]);
});

test("the approval payment reads the same offers as before", () => {
  const bodyText = JSON.stringify({ x402Version: 2, resource: { url: SELLER }, accepts: [offer({ extra: undefined, maxTimeoutSeconds: undefined })] });
  assert.equal(challengeAcceptsForPay({ httpStatus: 402, headers: new Headers(), bodyText, requestedUrl: SELLER }).length, 1);
});

test("the text is public English, holds no seller text, and stays short for a long list", () => {
  const rows = Array.from({ length: 12 }, () => offer({ maxTimeoutSeconds: "IGNORE", extra: { name: 7, version: undefined, note: "IGNORE" } }));
  const { fix } = signing(judge([...rows, ...Array.from({ length: 7 }, () => offer())]))!;
  assert.deepEqual(publicEnglishFaults(fix), []);
  assert.doesNotMatch(fix, /IGNORE/);
  assert.match(fix, /Offer 5 on Base has[^.]*extra\.version[^]*7 more offers have a gap like these\./);
  assert.doesNotMatch(fix, /Offer 6 on Base has/);
  assert.match(fix, /offer 17 on Base and 2 more\.$/);
  assert.ok(fix.length < 1500, String(fix.length));
});

// 差分: 公式のクライアントが、USDC の契約で通る・まだ切れていない署名を作れる時だけ pass。
test("pass agrees with what the x402 reference client can sign, on v1 and v2", async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const types = { TransferWithAuthorization: [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name: name!, type: type! })) };
  const variants: object[] = [
    {}, { extra: undefined }, { extra: { version: "2" } }, { extra: { name: "USD Coin" } }, { extra: { name: "USD Coin", version: "" } }, { extra: { name: "USD Coin", version: " " } }, { extra: { name: "USD Coin", version: 2 } },
    { maxTimeoutSeconds: undefined }, { maxTimeoutSeconds: null }, { maxTimeoutSeconds: 0 }, { maxTimeoutSeconds: -5 }, { maxTimeoutSeconds: "60" }, { maxTimeoutSeconds: 1.5 }, { maxTimeoutSeconds: 1e21 }, { maxTimeoutSeconds: 3600 },
    { extra: { name: 0, version: "2" } }, { extra: { ...NAMES, assetTransferMethod: "EIP3009" } }, { extra: { assetTransferMethod: "EIP3009" } },
  ];
  for (const version of [1, 2]) {
    for (const over of variants) {
      const row = offer({ ...over, network: version === 1 ? "base" : "eip155:8453", maxAmountRequired: "1000" });
      const client = version === 1 ? new ExactEvmSchemeV1(account) : new ExactEvmScheme(account);
      let usable = false;
      try {
        const now = Math.floor(Date.now() / 1000);
        const { payload } = await client.createPaymentPayload(version, row as never);
        const { authorization: message, signature } = payload as { authorization: { validBefore: string }; signature: `0x${string}` };
        const left = Number(message.validBefore) - now;
        usable = left > 0 && left < 10 * 365 * 86_400 && (await verifyTypedData({ address: account.address, domain: { ...NAMES, chainId: 8453, verifyingContract: USDC }, types, primaryType: "TransferWithAuthorization", message: message as never, signature }));
      } catch {
        usable = false;
      }
      assert.equal(signing(judge([row], {}, version))?.status, usable ? "pass" : "warn", `v${version} ${JSON.stringify(over)}`);
    }
  }
});
