/**
 * Base Builder Codes（ERC-8021）の data suffix（2026-12-09 オーナー承認「Base その後の提案も含めて承認」）。
 * vet402 自身が Base に出す tx（ERC-8004 の Validation Registry への書き込み・Reputation の giveFeedback）の
 * calldata の末尾に付け、Base の帰属に vet402 を数えさせる。x402 の支払い（EIP-3009 の署名を facilitator が出す）には付かない。
 * コードは環境変数 BASE_BUILDER_CODE。未設定・形が違う時は undefined を返し、tx は今までどおり（付けない）。
 *
 * 形は Schema 0（canonical registry）: ASCII のコード（カンマ区切り）＋ 長さ 1 byte ＋ schema id 0x00 ＋ 16 byte の印 0x8021…8021。
 * ox/erc8021 の Attribution.toDataSuffix と同じ出力（tests/builder-code.test.ts が ox の例の値で確かめる）。ox は直接の依存に無いので自前で組む。
 */
const ERC8021_MARKER = "80218021802180218021802180218021";

export function builderCodeDataSuffix(code = process.env.BASE_BUILDER_CODE): `0x${string}` | undefined {
  const codes = (code ?? "")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  if (codes.length === 0 || !codes.every((c) => /^[a-z0-9_]{1,32}$/.test(c))) return undefined;
  const ascii = Buffer.from(codes.join(","), "ascii");
  if (ascii.length > 255) return undefined;
  return `0x${ascii.toString("hex")}${ascii.length.toString(16).padStart(2, "0")}00${ERC8021_MARKER}`;
}
