import type { DeliveryReader } from "./goal-run.js";
import type { Job } from "./run.js";
/**
 * Keeps the answer to each paid request, one file per job, and says whether it delivered. Give `onAnswer` to `sellerOf`.
 * The first answer stays. An answer that is 202, was cut off or is larger than `maxBodyBytes` is `unknown`, so no other shop is paid for it.
 */
export declare function deliveryFromAnswer({ folder, maxBodyBytes, bodyTimeoutMs }: {
    folder: string;
    maxBodyBytes?: number;
    bodyTimeoutMs?: number;
}): {
    onAnswer: (job: Job, response: Response) => Promise<void>;
    read: DeliveryReader["read"];
    /** The body of the first answer, whatever `read` says about it. Null when no answer is on file. */
    readBody: (jobId: string) => Promise<Uint8Array | null>;
    /** The body by its digest and size. Null when no answer is on file. */
    readAnswer: (jobId: string) => Promise<{
        sha256: string;
        bytes: number;
    } | null>;
};
