import type { JobStore } from "./run.js";
/** A job store in one folder on one disk: {@link revisionFiles} for jobs. Use one folder for one `termsId`. */
export declare function fileStore(input: {
    folder: string;
    termsId: string;
}): JobStore;
