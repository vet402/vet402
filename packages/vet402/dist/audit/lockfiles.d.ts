export type SdkEcosystem = "npm" | "PyPI";
export type SdkPackage = {
    name: string;
    ecosystem: SdkEcosystem;
    version: string;
};
/** x402 packages the lockfile names without a release number that can be compared (workspace, git or file source, or a version of another form). */
export type SdkNotPublished = {
    name: string;
    ecosystem: SdkEcosystem;
};
export type LockfileRead = {
    packages: SdkPackage[];
    notPublished: SdkNotPublished[];
    /** x402 entries past MAX_SDK_VERSIONS. They are counted and left out. */
    leftOut: number;
};
/** Distinct x402 package versions kept from one lockfile. Real projects have fewer than 20. */
export declare const MAX_SDK_VERSIONS = 200;
export declare class LockfileUnreadable extends Error {
    readonly file: string;
    constructor(file: string);
}
export declare function lockfileKind(baseName: string): "readable" | "unread_format" | null;
/** x402, @x402/core, x402-next, @coinbase/x402, fastapi-x402. "vet402" and "nox402x" do not count. */
export declare function isX402PackageName(name: string): boolean;
export declare function parseLockfile(baseName: string, text: string): LockfileRead;
/** The same work in small steps. JSON.parse is the one long step, and its length follows the size of the file. */
export declare function parseLockfileSteps(baseName: string, text: string): Generator<void, LockfileRead, void>;
