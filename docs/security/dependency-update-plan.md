# Production dependency update plan

Measured with `npm audit --omit=dev` at 2026-12-11T12:27:50Z on this worktree (`package-lock.json` at `fae239c2`). Result: critical 0, high 0, moderate 3, low 2. No package was upgraded in this change. `package.json` was not edited.

CI already runs `npm audit --omit=dev --audit-level=high` (`.github/workflows/ci.yml`). Moderate and low do not fail that job. This plan does not lower that gate.

## What is installed

| Audit name | Severity | Installed | Where | Audit's suggested fix |
| --- | --- | --- | --- | --- |
| protobufjs | moderate | 8.6.6 nested under `@hiero-ledger/sdk` | `@x402/hedera` 2.31.0 depends on `@hiero-ledger/sdk` 2.90.1 | downgrade `@x402/hedera` to 2.17.0 (`isSemVerMajor`) |
| @hiero-ledger/sdk | moderate | 2.90.1 | via `@x402/hedera` 2.31.0 | same downgrade |
| @x402/hedera | moderate | 2.31.0 direct | `package.json` | same downgrade |
| elliptic | low | 6.6.1 | `@phala/dcap-qvl` 0.7.3 | downgrade `@phala/dcap-qvl` to 0.2.0 (`isSemVerMajor`) |
| @phala/dcap-qvl | low | 0.7.3 direct | `package.json` | same downgrade |

The root `protobufjs` entry in the lockfile is 8.8.1, which is outside the audited range 8.0.0–8.7.2. The finding is the nested 8.6.6 copy, not the root copy.

## Plan

1. Do not apply the audit's downgrade of `@x402/hedera` from 2.31.0 to 2.17.0. That drops a current direct dependency by a major step to clear a nested copy.
2. First try, in a later change, an `overrides` entry that forces `protobufjs` to 8.8.1 (the version already at the repo root, outside the audited range). Then run the Hedera payer tests. If those tests fail, drop the override and wait for `@hiero-ledger/sdk` to depend on a protobufjs outside 8.0.0–8.7.2.
3. Do not downgrade `@phala/dcap-qvl` from 0.7.3 to 0.2.0. Watch for a release that stops depending on `elliptic`, or that moves to a maintained curve library. Until then the low finding stays, and CI continues to ignore it because the gate is high.
4. Dependabot for this repo is `.github/dependabot.yml`. It opens update PRs. It does not merge them, and it does not cover `examples/`.

Reachability of the moderate and low findings through a seller response was not traced in this change.
