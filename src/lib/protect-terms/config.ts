function envBool(name: string, defaultValue: boolean): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  if (!v) return defaultValue;
  if (v === "false" || v === "0" || v === "off" || v === "no") return false;
  if (v === "true" || v === "1" || v === "on" || v === "yes") return true;
  return defaultValue;
}

/** Fetch Protect seller terms into protect_terms_snapshot (default off). Display uses PROTECT_TERMS_ENABLED (lane B). */
export function protectTermsFetchEnabled(): boolean {
  return envBool("PROTECT_TERMS_FETCH_ENABLED", false);
}