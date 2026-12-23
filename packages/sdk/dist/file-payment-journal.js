async function fileOf(dir, key) {
    const { join } = await import("node:path");
    const { createHash } = await import("node:crypto");
    return join(dir, `${createHash("sha256").update(key).digest("hex")}.json`);
}
/**
 * Keeps payment records in `dir`, which is created when missing. Processes that share the directory see each other's
 * payments. Two that start the same request at the same moment can still both sign.
 */
export function createFilePaymentJournal(dir) {
    if (typeof dir !== "string" || dir.trim() === "")
        throw new Error("invalid_payment_journal: pass a directory path");
    return {
        get: async (key) => {
            const { readFile } = await import("node:fs/promises");
            try {
                return JSON.parse(await readFile(await fileOf(dir, key), "utf8"));
            }
            catch (error) {
                if (error?.code === "ENOENT")
                    return null;
                throw error;
            }
        },
        put: async (key, record) => {
            const { chmod, mkdir, open, rename, rm } = await import("node:fs/promises");
            const path = await fileOf(dir, key);
            if (record.state === "paid" && record.delivered === true && key.startsWith("vet402:request:")) {
                await rm(path, { force: true });
                return;
            }
            await mkdir(dir, { recursive: true, mode: 0o700 });
            const part = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}`;
            const file = await open(part, "wx", 0o600);
            try {
                await file.writeFile(`${JSON.stringify(record)}\n`);
                await file.sync();
            }
            finally {
                await file.close();
            }
            await chmod(part, 0o600);
            await rename(part, path);
        },
    };
}
