// Loaded with --import. Kills the process at the KILL_AT-th file call after the first write to ~/.vet402 begins.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const at = Number(process.env["KILL_AT"]);
let count = 0;
let armed = false;
const die = () => {
  process.kill(process.pid, "SIGKILL");
  for (;;); // the signal arrives here
};
for (const name of ["mkdirSync", "chmodSync", "openSync", "fchmodSync", "writeFileSync", "fsyncSync", "closeSync", "renameSync", "rmSync"]) {
  const real = fs[name];
  fs[name] = (...args) => {
    if (name === "mkdirSync" && String(args[0]).endsWith(".vet402")) armed = true;
    if (armed && ++count === at) {
      if (name === "writeFileSync") real(args[0], args[1].slice(0, 20)); // half of a file
      die();
    }
    return real(...args);
  };
}
syncBuiltinESMExports();
