/** P3-3 parentOrderRef verification (default off; does not affect payment paths). */

function envBool(name: string, defaultValue: boolean): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  if (!v) return defaultValue;
  if (v === "false" || v === "0" || v === "off" || v === "no") return false;
  if (v === "true" || v === "1" || v === "on" || v === "yes") return true;
  return defaultValue;
}

export function parentOrderRefEnabled(): boolean {
  return envBool("PARENT_ORDER_REF_ENABLED", false);
}