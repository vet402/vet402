import type { JobStore } from "./run.js";
/**
 * A job store in one folder on one disk. Use one folder for one `termsId`.
 *
 * Every revision is its own file, `<sha256 of the job id>.<rev>.json`, and a file is never changed or removed.
 * `link` creates a name only when it does not exist, so of all processes that write the same revision exactly one wins.
 * There is no lock, so nothing is left behind when a process dies. A file that cannot be read is an error, never an empty store.
 */
export declare function fileStore(input: {
    folder: string;
    termsId: string;
}): JobStore;
