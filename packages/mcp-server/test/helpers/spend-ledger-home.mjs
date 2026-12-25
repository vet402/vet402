import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function lsHomeVet402() {
  try {
    return readdirSync(join(homedir(), ".vet402")).sort().join(",");
  } catch {
    return "";
  }
}