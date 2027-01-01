import type { ProtectNeverUsedFacts } from "./buy-route.js";
import { ensureProtectUsedMark } from "./buy-journal.js";
import { type ProtectChild } from "./protect-child.js";
import type { BuyToolDeps } from "./buy-tool-types.js";
export declare function protectNeverUsedFacts(env: Record<string, string | undefined>): Promise<ProtectNeverUsedFacts>;
export declare function acquireChild(deps: BuyToolDeps): Promise<ProtectChild | null>;
export { ensureProtectUsedMark };
