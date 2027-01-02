export declare const nameOf: (id: string) => string;
/**
 * Rows with revisions in one folder on one disk. `parse` throws for a text that is not the row with that name and revision.
 *
 * Every revision is its own file, `<sha256 of the row id>.<rev>.json`, and a file is never changed or removed.
 * `link` creates a name only when it does not exist, so of all processes that write the same revision exactly one wins.
 * There is no lock, so nothing is left behind when a process dies. A file that cannot be read is an error, never an empty store.
 */
export declare function revisionFiles<T>(folder: string, parse: (text: string, name: string, rev: number) => T): {
    heads: () => Map<string, number>;
    load: (name: string, rev: number) => T;
    read: (id: string) => Promise<T | null>;
    write: (id: string, expectedRev: number | null, text: string) => Promise<boolean>;
};
