import { PROTECT_SELLER_CLI_PACKAGE_VERSION } from "@/lib/protect-signup/config";
import { PROTECT_SIGNUP_CLI_NOT_OPEN } from "@/lib/protect-signup/copy";

function shellQuote(s: string): string {
  if (/^[A-Za-z0-9_./:@]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function buildProtectOpenCommand(input: {
  shopPath: string;
  packageVersion?: string | null;
}): { ok: true; line: string } | { ok: false; message: string } {
  const version = input.packageVersion === undefined ? PROTECT_SELLER_CLI_PACKAGE_VERSION : input.packageVersion;
  if (version === null || version === "") return { ok: false, message: PROTECT_SIGNUP_CLI_NOT_OPEN };
  const parts = [
    "npx",
    shellQuote(`@vet402/protect-seller@${version}`),
    "open",
    shellQuote(input.shopPath),
  ];
  return { ok: true, line: parts.join(" ") };
}