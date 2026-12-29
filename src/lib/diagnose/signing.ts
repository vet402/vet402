// EIP-3009 の署名に要る 3 つの欄（maxTimeoutSeconds・extra.name・extra.version）の検査。
// 公式の TypeScript のクライアント（x402-foundation/x402 の evm exact。v1 も v2 も同じ欄）の動き:
//   name か version が無い・空・0・false → 署名の前に throw ／ 文字列でない・空白だけ → 署名はするが、USDC の契約の検証に通らない
//   maxTimeoutSeconds が無い・小数 → validBefore を作れず throw ／ 0・負・null → 期限の切れた署名 ／ 文字列 → 時刻に文字として続き、期限が壊れる
import { publicChainLabel } from "@/lib/observatory/chains";
import { canonicalNetwork, isKnownMainnet, networkFamily } from "./assets";
import { fixFor } from "./copy";
import type { ParsedAccept } from "./parse";

export function offerLabel(accept: ParsedAccept): string {
  return `offer ${accept.index + 1}${isKnownMainnet(accept.network) ? ` on ${publicChainLabel(canonicalNetwork(accept.network))}` : ""}`;
}

// 仕様（scheme_exact_evm.md）にある、別の欄で払う方式。ほかの書き方（大文字の EIP3009 など）は、v2 の公式クライアントが EIP-3009 として署名する。
const OTHER_TRANSFER_METHODS = new Set<unknown>(["permit2", "erc7710", "transaction-proof"]);

/** EVM の exact で、EIP-3009 で払う提示か。仕様では assetTransferMethod が無ければ eip3009。 */
export function signsEip3009(accept: ParsedAccept): boolean {
  if (accept.scheme.toLowerCase() !== "exact" || networkFamily(accept.network) !== "evm") return false;
  return !OTHER_TRANSFER_METHODS.has(accept.extra?.assetTransferMethod);
}

type SigningGaps = { missing: string[]; notText: string[]; badTimeout: boolean };

function signingGaps(accept: ParsedAccept): SigningGaps {
  const gaps: SigningGaps = { missing: [], notText: [], badTimeout: false };
  const timeout = accept.asWritten?.maxTimeoutSeconds;
  if (timeout === undefined) gaps.missing.push("maxTimeoutSeconds");
  else if (!Number.isSafeInteger(timeout) || (timeout as number) <= 0) gaps.badTimeout = true;
  for (const key of ["name", "version"] as const) {
    const value = accept.extra?.[key];
    if (!value) gaps.missing.push(`extra.${key}`);
    else if (typeof value !== "string" || value.trim() === "") gaps.notText.push(`extra.${key}`);
  }
  return gaps;
}

/** この提示は EIP-3009 で署名する物で、3 つの欄のどれかが使えない。 */
export function lacksSigningParams(accept: ParsedAccept): boolean {
  if (!signsEip3009(accept)) return false;
  const gaps = signingGaps(accept);
  return gaps.missing.length > 0 || gaps.notText.length > 0 || gaps.badTimeout;
}

const list = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const MAX_OFFERS = 5;

function gapText(gaps: SigningGaps): string {
  return list([
    ...(gaps.missing.length > 0 ? [`no ${gaps.missing.join(", no ")}`] : []),
    ...(gaps.notText.length > 0 ? [`no usable text in ${list(gaps.notText)}`] : []),
    ...(gaps.badTimeout ? ["a maxTimeoutSeconds that is not a usable positive whole number"] : []),
  ]);
}

/** warn の文: どの提示のどの欄か、クライアントで何が起きるか、使える提示が残っているか。usable は、推奨に要る検査を通った提示。 */
export function signingWarnText(accepts: readonly ParsedAccept[], usable: readonly ParsedAccept[]): string {
  const rows = accepts.filter(lacksSigningParams).map((accept) => ({ accept, gaps: signingGaps(accept) }));
  const some = (test: (gaps: SigningGaps) => boolean) => rows.some((r) => test(r.gaps));
  const rest = usable.filter((accept) => !lacksSigningParams(accept)).map(offerLabel);
  const more = (total: number) => (total > MAX_OFFERS ? ` and ${total - MAX_OFFERS} more` : "");
  return [
    fixFor("signing_params", "warn"),
    ...rows.slice(0, MAX_OFFERS).map((r) => `${capital(offerLabel(r.accept))} has ${gapText(r.gaps)}.`),
    ...(rows.length > MAX_OFFERS ? [`${rows.length - MAX_OFFERS} more offers have a gap like these.`] : []),
    ...(some((g) => g.missing.some((f) => f !== "maxTimeoutSeconds")) ? ["Without extra.name or extra.version, the x402 TypeScript reference client stops before it signs."] : []),
    ...(some((g) => g.notText.length > 0) ? ["With a name or version that is not text, the signature does not match the token contract."] : []),
    ...(some((g) => g.missing.includes("maxTimeoutSeconds")) ? ["Without maxTimeoutSeconds, that client cannot set when the payment expires and stops before it signs."] : []),
    ...(some((g) => g.badTimeout) ? ["With a maxTimeoutSeconds that is not a usable positive whole number, that client stops or signs a wrong expiry time."] : []),
    rest.length > 0
      ? `Offers without this problem that passed the checks a recommendation needs: ${rest.slice(0, MAX_OFFERS).join(", ")}${more(rest.length)}.`
      : "No offer without this problem passed the checks a recommendation needs.",
  ].join(" ");
}
