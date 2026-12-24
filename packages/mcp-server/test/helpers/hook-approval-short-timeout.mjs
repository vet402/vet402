import { approvalRequestTestHooks } from "../../dist/approval-request.js";

approvalRequestTestHooks.timeoutMsOverride = 2_000; // Long enough to connect on a loaded CI host, so only the answer is late.