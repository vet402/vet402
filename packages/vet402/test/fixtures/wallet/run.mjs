// Runs one wallet function as a real process: run.mjs <folder of the build> <create|backup|restore> <home>
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [build, command, home] = process.argv.slice(2);
if (process.env["TEST_UMASK"]) process.umask(Number.parseInt(process.env["TEST_UMASK"], 8));
if (process.env["TEST_PLATFORM"]) Object.defineProperty(process, "platform", { value: process.env["TEST_PLATFORM"] });
const wallet = await import(pathToFileURL(join(build, "wallet-cli.js")).href);
if (command === "create") process.stdout.write(`${JSON.stringify(await wallet.createWallet(home))}\n`);
else process.exitCode = await wallet[command === "backup" ? "walletBackup" : "walletRestore"](home, wallet.processWalletIo());
