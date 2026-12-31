/** User-visible English for the Protect signup flow (S13 design §1). */

export const PROTECT_SIGNUP_ERR_READ_402 = "vet402 could not read a 402 from this URL.";

export const PROTECT_SIGNUP_ERR_KEYS =
  "Use up to 10 keys. Each key can have letters, digits, dots, hyphens and underscores, up to 40 characters, and 120 characters in total.";

export const PROTECT_SIGNUP_SUCCESS_REGISTERED =
  "Registered. vet402 shows your Protect terms after it next reads your 402. This can take up to 2 days. This changes no verdict.";

export const PROTECT_SIGNUP_NOT_OPEN = "Protect seller signup is not open yet.";

export const PROTECT_SIGNUP_GENERIC_ERROR = "vet402 could not complete this step. Try again in a minute.";

export const PROTECT_SIGNUP_CLI_NOT_OPEN = "Protect seller signup is not open yet.";

export const PROTECT_SIGNUP_ROTATE_REVOKE_LINE =
  "To rotate or revoke a delivery key, run rotate or revoke from @vet402/protect-seller, or email support@vet402.com.";

export const PROTECT_SIGNUP_NOT_ON_REGISTRY = "Not on the registry now.";

export const PROTECT_SIGNUP_READ_402_HINT =
  "Optional. If your API already answers with a 402, vet402 fills in the method and path.";

export const PROTECT_SIGNUP_UPSTREAM_QUERY_LINE =
  "A buyer's GET query reaches this URL as sent.";

export const PROTECT_SIGNUP_OPEN_GUIDE = [
  "Save the JSON above as shop.json on the machine that will run the seller.",
  "Set the BASE_RPC_URL environment variable to a Base RPC URL, then run the command.",
  "Point your public seller paths and /.well-known/vet402-protect.json at 127.0.0.1:8787.",
  "Keep the inner server that upstream calls unreachable from the public internet.",
  "Keep the command running. A host that stays up and disk that persists are required. Serverless alone is not enough.",
  "Do not delete the vet402-seller folder. Back it up. It holds the delivery key and order records. If you lose the key you cannot replace it from this page.",
] as const;