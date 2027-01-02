/** POST /api/v1/sellers/setup and /sellers/setup. Off unless the value is exactly "true". */
export const SELLER_SETUP_PATH = "/sellers/setup";

export function sellerSetupEnabled(): boolean {
  return process.env.SELLER_SETUP_ENABLED === "true";
}
