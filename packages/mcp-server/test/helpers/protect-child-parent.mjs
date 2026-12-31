// A server that starts the child. It asks for a payment and is killed by the test, or with "idle" it has nothing left to do.
import { startProtectChild } from "../../dist/protect-child.js";

const options = JSON.parse(process.argv[2]);
const started = await startProtectChild(options);
process.stdout.write(`${JSON.stringify(started.ok ? { pid: started.child.pid } : started)}\n`);
if (started.ok && process.argv[3] !== "idle") process.stdout.write(`${JSON.stringify(await started.child.call("protect_pay", {}, 5_000))}\n`);
