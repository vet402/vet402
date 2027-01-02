/**
 * The total of `unboughtSellers` in one file, for a limit that outlives the process and is shared by processes on one
 * computer. Each reservation reads and writes the file under a lock. A file that cannot be read stops the payment.
 */
export function createFileUnboughtLedger(path) {
    if (typeof path !== "string" || path === "")
        throw new TypeError("createFileUnboughtLedger needs a file path");
    let turn = Promise.resolve();
    let written = false;
    async function reserve(amount, maxTotal) {
        const { mkdir, open, readFile, rename } = await import("node:fs/promises");
        const { dirname, resolve } = await import("node:path");
        const { withFileLock } = await import("./file-spend-ledger.js");
        const file = resolve(path);
        const dir = dirname(file);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        return withFileLock(dir, `${file}.lock`, async (token) => {
            const raw = await readFile(file, "utf8").catch((error) => {
                // A file that was here and is gone would start the limit again.
                if (error.code === "ENOENT" && !written)
                    return null;
                throw error;
            });
            let held = 0n;
            if (raw !== null) {
                const saved = JSON.parse(raw);
                if (saved?.version !== 1 || typeof saved.held !== "string" || !/^[0-9]+$/.test(saved.held))
                    throw new Error("unbought_ledger_unreadable");
                held = BigInt(saved.held);
            }
            if (held + amount > maxTotal)
                return false;
            const part = `${file}.${token}`;
            const out = await open(part, "wx", 0o600);
            try {
                await out.writeFile(JSON.stringify({ version: 1, held: (held + amount).toString() }));
                await out.sync();
            }
            finally {
                await out.close();
            }
            await rename(part, file);
            // The new name has to outlive a power loss too, before the payment is signed.
            // Windows cannot open a folder this way.
            if (process.platform !== "win32") {
                const folder = await open(dir, "r");
                try {
                    await folder.sync();
                }
                finally {
                    await folder.close();
                }
            }
            written = true;
            return true;
        });
    }
    return {
        // One at a time in this process, so that many calls do not wait for the lock against each other.
        reserve: (amount, maxTotal) => {
            const mine = turn.then(() => reserve(amount, maxTotal));
            turn = mine.catch(() => undefined);
            return mine;
        },
    };
}
