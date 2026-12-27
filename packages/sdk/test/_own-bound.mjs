// Upper bound for tests that prove a short deadline (20 to 80 ms) or a caller's abort ended a call.
// The other way such a call can end is the SDK's default deadline, so half of that default separates the two
// on any machine speed. A fixed 100 to 500 ms also measured how busy the runner was.
import { DEFAULT_REQUEST_TIMEOUT_MS } from "../dist/index.js";

export const OWN_BOUND_MS = DEFAULT_REQUEST_TIMEOUT_MS / 2;
