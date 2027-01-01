import type { BuyCallTiming, BuyToolDeps, BuyToolInput, BuyToolOutput } from "./buy-tool-types.js";
export declare function runOnce(input: BuyToolInput, deps: BuyToolDeps, timing: BuyCallTiming): Promise<BuyToolOutput>;
