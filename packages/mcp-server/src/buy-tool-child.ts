import { createRequire } from "node:module";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProtectNeverUsedFacts } from "./buy-route.js";
import { ensureProtectUsedMark, protectUsedMarkStatus } from "./buy-journal.js";
import { resolveSpendDirectory } from "./spend-ledger-env.js";
import { startProtectChild, type ProtectChild, type ProtectChildOptions } from "./protect-child.js";
import type { BuyToolDeps } from "./buy-tool-types.js";
import { protectConfigPath } from "./buy-tool-wallet.js";
import {
  childCooldownActive,
  getSharedChild,
  getStartingChild,
  markChildFailed,
  setSharedChild,
  setStartingChild,
} from "./buy-tool-state.js";

const requirePkg = createRequire(fileURLToPath(import.meta.url));

function countProtectPayRows(env: Record<string, string | undefined>): { ledgerRead: boolean; protectRows: number } {
  const dir = resolveSpendDirectory(env);
  if (dir === null) return { ledgerRead: false, protectRows: 0 };
  try {
    const raw = JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8")) as { rows?: unknown };
    const rows = Array.isArray(raw.rows) ? raw.rows : [];
    let n = 0;
    for (const row of rows) {
      if (typeof row === "object" && row !== null && (row as { tool?: string }).tool === "protect_pay") n += 1;
    }
    return { ledgerRead: true, protectRows: n };
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "ENOENT") return { ledgerRead: true, protectRows: 0 };
    return { ledgerRead: false, protectRows: 0 };
  }
}

function configWasGiven(env: Record<string, string | undefined>): boolean {
  try {
    // The link itself: one that leads nowhere is a config that broke.
    lstatSync(protectConfigPath(env));
    return true;
  } catch (error) {
    // Only a path that is not there. What is there and cannot be read was given.
    return (error as { code?: string } | null)?.code !== "ENOENT";
  }
}

/**
 * The one version of @vet402/protect this server was tested with. Null: none yet, so Protect is not started. A version
 * without rows on the spend ledger or without `resume_only` must never be started here.
 */
const PROTECT_VERSION: string | null = null;

function resolveProtectPackage(): { entry: string; version: string } | null {
  if (PROTECT_VERSION === null) return null;
  try {
    const pkgPath = requirePkg.resolve("@vet402/protect/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string; bin?: Record<string, string> };
    const rel = pkg.bin?.["vet402-protect"];
    if (typeof rel !== "string" || pkg.version !== PROTECT_VERSION) return null;
    return { entry: join(dirname(pkgPath), rel), version: PROTECT_VERSION };
  } catch {
    return null;
  }
}

export async function protectNeverUsedFacts(env: Record<string, string | undefined>): Promise<ProtectNeverUsedFacts> {
  const { ledgerRead, protectRows } = countProtectPayRows(env);
  const used = await protectUsedMarkStatus(env);
  return {
    ledgerRead,
    protectRows,
    configGiven: configWasGiven(env),
    usedMark: used === true || used === "unknown",
  };
}

export async function acquireChild(deps: BuyToolDeps): Promise<ProtectChild | null> {
  const sharedChild = getSharedChild();
  if (sharedChild?.alive() && sharedChild.unchanged()) return sharedChild;
  if (sharedChild !== null) {
    sharedChild.close();
    setSharedChild(null);
  }
  if (getStartingChild() !== null) return getStartingChild();
  if (childCooldownActive()) return null;

  const start = deps.startProtect ?? startProtectChild;
  const injected = deps.protect;
  const pkg = injected ?? resolveProtectPackage();
  if (pkg === null) {
    markChildFailed();
    return null;
  }
  const options: ProtectChildOptions = {
    ...pkg,
    configFile: injected?.configFile ?? protectConfigPath(deps.env),
    env: deps.env,
  };
  const launch = (async () => {
    try {
      const opened = await start(options);
      if (!opened.ok) {
        markChildFailed();
        return null;
      }
      setSharedChild(opened.child);
      return opened.child;
    } catch {
      markChildFailed();
      return null;
    } finally {
      setStartingChild(null);
    }
  })();
  setStartingChild(launch);
  return launch;
}

export { ensureProtectUsedMark };