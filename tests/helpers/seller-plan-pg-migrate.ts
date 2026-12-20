import { execFileSync } from "node:child_process";
import { join } from "node:path";

const SELLER_PLAN_SQL = [
  "2026-12-12-seller-plan.sql",
  "2026-12-20-seller-plan-proof-token-hash.sql",
  "2026-12-20-seller-plan-refused-nonces.sql",
  "2026-12-20-seller-plan-verifying-state.sql",
] as const;

export function applySellerPlanPgMigrations(databaseUrl: string): void {
  for (const name of SELLER_PLAN_SQL) {
    execFileSync(
      "psql",
      [databaseUrl, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", name)],
      { stdio: "pipe" },
    );
  }
}