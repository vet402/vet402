import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { isAbsolute, join } from "node:path";
const NAME = /^([0-9a-f]{64})\.([1-9][0-9]{0,8})\.json$/;
const code = (e) => e.code;
export const nameOf = (id) => createHash("sha256").update(id).digest("hex");
function lastOf(revs) {
    const last = Math.max(...revs);
    if (last !== revs.length)
        throw new Error("store_row_invalid");
    return last;
}
/**
 * Rows with revisions in one folder on one disk. `parse` throws for a text that is not the row with that name and revision.
 *
 * Every revision is its own file, `<sha256 of the row id>.<rev>.json`, and a file is never changed or removed.
 * `link` creates a name only when it does not exist, so of all processes that write the same revision exactly one wins.
 * There is no lock, so nothing is left behind when a process dies. A file that cannot be read is an error, never an empty store.
 */
export function revisionFiles(folder, parse) {
    if (!isAbsolute(folder))
        throw new Error("folder_not_absolute");
    /** The last revision of every job. Throws when a revision is missing in between. */
    const heads = () => {
        let names;
        try {
            names = readdirSync(folder);
        }
        catch (e) {
            if (code(e) === "ENOENT")
                return new Map();
            throw e;
        }
        const revs = new Map();
        for (const name of names) {
            const m = NAME.exec(name);
            if (m)
                revs.set(m[1], [...(revs.get(m[1]) ?? []), Number(m[2])]);
            else if (!/^\.[0-9a-f]{32}\.tmp$/.test(name))
                throw new Error("store_folder_has_other_files");
        }
        return new Map([...revs].map(([name, all]) => [name, lastOf(all)]));
    };
    const load = (name, rev) => {
        const fd = openSync(join(folder, `${name}.${rev}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            return parse(readFileSync(fd, "utf8"), name, rev);
        }
        finally {
            closeSync(fd);
        }
    };
    const read = async (id) => {
        const rev = heads().get(nameOf(id));
        return rev === undefined ? null : load(nameOf(id), rev);
    };
    /** True when this call wrote the revision after `expectedRev`. */
    const write = async (id, expectedRev, text) => {
        const name = nameOf(id);
        const rev = (expectedRev ?? 0) + 1;
        parse(text, name, rev); // What could not be read back is not written.
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        if ((heads().get(name) ?? 0) !== rev - 1)
            return false;
        const tmp = join(folder, `.${randomBytes(16).toString("hex")}.tmp`);
        const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
        try {
            try {
                if (writeSync(fd, text) !== Buffer.byteLength(text))
                    throw new Error("store_row_invalid");
                fsyncSync(fd);
            }
            finally {
                closeSync(fd);
            }
            linkSync(tmp, join(folder, `${name}.${rev}.json`));
        }
        catch (e) {
            if (code(e) === "EEXIST")
                return false;
            throw e;
        }
        finally {
            unlinkSync(tmp);
        }
        const dir = openSync(folder, constants.O_RDONLY);
        try {
            fsyncSync(dir);
        }
        finally {
            closeSync(dir);
        }
        return true;
    };
    return { heads, load, read, write };
}
