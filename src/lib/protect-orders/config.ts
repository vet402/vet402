/** Orders paid with Protect on /sellers/<host> and in check_my_x402_endpoint. Off unless the value is a clear yes. */
export function protectOutcomesPublicEnabled(): boolean {
  return ["true", "1", "on", "yes"].includes((process.env.PROTECT_OUTCOMES_PUBLIC_ENABLED ?? "").trim().toLowerCase());
}
