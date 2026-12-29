// The CLI in its own process,. KILL_AT names the step at which the process kills itself.
import { main } from "../../../dist/cli.js";

const { KILL_AT, CHECK_MS, ...env } = process.env;
const step = (name) => {
  if (name === KILL_AT) process.kill(process.pid, "SIGKILL");
};
process.exitCode = await main(process.argv.slice(2), process.stdout, process.stderr, { step, env, ...(CHECK_MS ? { checkTimeoutMs: Number(CHECK_MS) } : {}) });
process.exit();
