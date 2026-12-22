import type { SdkEcosystem, SdkPackage } from "./lockfiles.js";
export declare const OSV_QUERY_URL = "https://api.osv.dev/v1/query";
export type SdkAdvisory = {
    id: string;
    aliases: string[];
    url: string;
    /** Severity word from the advisory (LOW, MODERATE, HIGH, CRITICAL), or null when it has none. */
    severity: string | null;
    summary: string | null;
    /** First release with the fix for this version's range. Empty when the advisory names none. */
    fixedIn: string[];
};
export type SdkAdvisoryRead = SdkPackage & {
    status: "advisory_found" | "none_published" | "unread";
    advisories: SdkAdvisory[];
};
export type AdvisoryOptions = {
    fetch?: typeof fetch;
    /** Whole comparison, all packages. */
    timeoutMs?: number;
    /** Packages beyond this many come back as unread. */
    maxPackages?: number;
};
export declare function compareWithAdvisories(packages: readonly SdkPackage[], opts?: AdvisoryOptions): Promise<SdkAdvisoryRead[]>;
/** -1, 0 or 1, or null when either version has a form this file does not order. */
export declare function compareVersions(a: string, b: string, ecosystem: SdkEcosystem): number | null;
