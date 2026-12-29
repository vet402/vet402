// The CLI in its own process. KILL_AT names the step at which the process kills itself, STOP_AT the step of a Ctrl-C.
import { main } from "../../../dist/cli.js";

const { KILL_AT, STOP_AT, CHECK_MS, ...env } = process.env;
const step = async (name) => {
  if (name === KILL_AT) process.kill(process.pid, "SIGKILL");
  if (name === STOP_AT) {
    process.kill(process.pid, "SIGINT");
    await new Promise((done) => setTimeout(done, 5_000));
  }
};
process.exitCode = await main(process.argv.slice(2), process.stdout, process.stderr, { step, env, ...(CHECK_MS ? { checkTimeoutMs: Number(CHECK_MS) } : {}) });
process.exit();
