// Regenerate fixture HTML then PNGs (see capture-first-call.sh).
import { execFileSync } from "node:child_process";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

execFileSync("node", ["--import", "tsx", path.join(__dirname, "generate-first-call-fixture.mjs")], {
  cwd: root,
  stdio: "inherit",
});
execFileSync("bash", [path.join(__dirname, "capture-first-call.sh")], {
  cwd: __dirname,
  stdio: "inherit",
});