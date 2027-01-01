/**
 * One mark per computer: Protect was used here. Created before the first Protect payment and never removed.
 */
import { access, constants, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SPEND_TEST_HOME_ENV } from "./spend-ledger-env.js";
import { homedir } from "node:os";

export const PROTECT_USED_NAME = "protect-used";

function vet402Root(env: Record<string, string | undefined>): string {
  const testRoot = env[SPEND_TEST_HOME_ENV]?.trim() ?? "";
  if (testRoot !== "") return testRoot;
  const home = env.HOME?.trim() ?? "";
  if (home !== "") return join(home, ".vet402");
  return join(homedir(), ".vet402");
}

export function protectUsedMarkPath(env: Record<string, string | undefined>): string {
  return join(vet402Root(env), "buy", PROTECT_USED_NAME);
}

/** Whether the mark is there. `unknown` when the directory could not be read. */
export async function protectUsedMarkStatus(env: Record<string, string | undefined>): Promise<boolean | "unknown"> {
  const path = protectUsedMarkPath(env);
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "ENOENT") return false;
    return "unknown";
  }
}

/** Creates the mark with mode 600. Returns false when it cannot be written (Protect must not pay). */
export async function ensureProtectUsedMark(env: Record<string, string | undefined>): Promise<boolean> {
  const path = protectUsedMarkPath(env);
  try {
    await mkdir(join(vet402Root(env), "buy"), { recursive: true, mode: 0o700 });
    await writeFile(path, "", { mode: 0o600, flag: "wx" }).catch(async (error) => {
      const code = (error as { code?: string } | null)?.code;
      if (code === "EEXIST") return;
      throw error;
    });
    await access(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}