# Changelog

## 0.2.0

- `cd ~ && npx -y vet402@latest setup` creates a small wallet on this computer, sets spending limits ($0.50 per payment and $2.00 per 24 hours) and adds the MCP server `vet402-wallet` to Claude Code, Codex, Cursor and Claude Desktop. It shows the plan and writes after a yes in the terminal, or with `--yes`. Then it starts the server and reads the wallet with it. Nothing is signed. `--dry-run`, `--app`, `--per-payment`, `--per-day` and `--remove` are described in the README. It pays with USDC on Base only. Programs that run as your user, including AI agents, can read the key. Native Windows is not supported.
- `cd ~ && npx -y vet402@latest wallet` shows the balance, the limits and what can be spent now. `wallet backup` and `wallet restore` handle the recovery words in a terminal.
- When the wallet holds less than a purchase needs, nothing is signed, and the answer names the balance, the amount needed and the address to fund. After USDC was added, the same purchase goes through without a wait.
- The package comes with `npm-shrinkwrap.json`, so `npx` installs the dependency versions of the release.
- `vet402/buyer` uses `@vet402/sdk` 0.16.0. See its CHANGELOG.

## 0.1.13

- `npx vet402 init` leaves a note of six lines for AI agents in the instruction files of a project (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md` or a Cursor rule): check an x402 URL before paying it. It shows the change and writes after a yes in the terminal, or with `--yes`. `--dry-run`, `--file`, `--remove` and `--mcp` are described in the README.
- The package description and keywords name what the package does in the words people search for.
- `npx vet402 check` sends the key in `VET402_API_KEY` when it is set. When the free checks without a key are used up for the day, the command says so, names the time they come back, and exits with code 3.
- `vet402/buyer` uses `@vet402/sdk` 0.15.1. While an earlier payment is unclear or brought no answer, `payOrRefuse` signs the same request again only when the chain shows that the payment expired unused, unless you pass `allowRepeatPayment`. A purchase that was answered does not hold the next one. It also names `keyless_daily_limit` and `rate_limited`. See the CHANGELOG of `@vet402/sdk` for 0.14.0 to 0.15.1.
- `vet402/seller` uses `@vet402/middleware` 0.5.4. The facilitator wrapper, imported from `@vet402/middleware/facilitator`, reads more network names and returns `payToReason`.

## 0.1.12

- `vet402/buyer` uses `@vet402/sdk` 0.13.0. `payOrRefuse` returns `paymentState`, takes `method`, `headers` and `body`, and does not sign the same request again while an earlier payment is unresolved. It reads the answer to its end and says when the answer is broken or empty.
- The buyer sample in the README runs as written on Base.

## 0.1.11

- `audit --advisories` compares the x402 package versions in your lockfiles with the advisories published on OSV. Without the flag the command makes no such request.
- Each audit finding carries `whatHappens`, one sentence on the effect of the matched line. It is a new field in `audit --json`.
- The fix texts of `validate_before_402`, `payto_from_request`, `price_from_request`, `pricing_from_request`, `payto_burn_or_zero` and `amount_not_integer_string` are reworded. The advice and the exit codes are the same.
- `.mts` and `.cts` files are read.
- The rules read the first 2,000 characters of a line. `filesWithLongLines` in `audit --json` and a line in the table name the files with longer ones. A destructuring of more than 2,000 characters is left alone.
- Fewer false matches. `testnet_left_in_config` counts settings, defaults, testnet RPC addresses, server registration, payout addresses keyed by a testnet and the signer of a server that settles, also when they span several lines, and leaves out imports, comment lines, log text, types and lines keyed by a network name. Lists of networks and docstrings can still match. `facilitator_verify_ignored` reads `is_valid` and leaves out a result handed back to the caller as it is. `nonce_reuse_unprotected` leaves out the definition of `settle`. `eip712_extra_missing` reads written terms, also behind `.map(`, `.push(` or a name in the same file, and leaves out types and code that reads the terms of somebody else.
- Split request-sourced payment config into static audit rules `payto_from_request` and `price_from_request`, with catalog alias `pricing_from_request` for older SARIF rule ids.
- Improve request taint tracking (typed destructuring, object spread into accepts) and avoid flagging catalog table lookups keyed by request fields.
- Map retired SARIF rule id `pricing_from_request` via successor rule `deprecatedIds` and exported filter helpers (`expandAuditRuleFilter`, `auditFindingMatchesRule`). Fix rename destructuring, multiline destructuring, and spread detection limited to accepts.