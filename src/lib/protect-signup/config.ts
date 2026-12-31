/** S13: Protect seller signup UI and relay. Default off (404 on page and API). */

function envBool(name: string, defaultValue: boolean): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  if (!v) return defaultValue;
  if (v === "false" || v === "0" || v === "off" || v === "no") return false;
  if (v === "true" || v === "1" || v === "on" || v === "yes") return true;
  return defaultValue;
}

export function protectSellerSignupEnabled(): boolean {
  return envBool("PROTECT_SELLER_SIGNUP_ENABLED", false);
}

/**
 * Published @vet402/protect-seller version for the copied signup command.
 * Null until npm publish: the page shows signup as not open instead of inventing a version.
 */
export const PROTECT_SELLER_CLI_PACKAGE_VERSION: string | null = null;

/** Protect の登録 API で鍵の交換・取り消しが開いたら true にする（Protect から「開いた」と連絡が来てから）。 */
export const PROTECT_SELLER_KEY_CHANGES_OPEN = false;

export const PROTECT_SIGNUP_PATH = "/sellers/protect";
