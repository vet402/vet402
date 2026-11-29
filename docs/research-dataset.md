# Research and regression datasets (F20)

vet402 publishes versioned datasets so researchers and evaluation teams can cite a fixed bundle instead of a moving live export. A DOI on Zenodo is a registration act and needs owner approval first. This document describes what the bundles contain and how to rebuild them from public endpoints.

## Research bundle (frozen months)

### Purpose

The research bundle joins consecutive frozen monthly ledger exports into one CSV with shared metadata. Each month in the period must already be frozen on the public site. The bundle matches the monthly freeze withholding rule: `resource_key` is left empty on rows of a seller with no delivered row in that month. The bundle does not include revenue, MRR, subscriber counts, or other KPI fields.

Newer monthly freezes end with three delivery columns: `delivery`, `delivery_reason` and `payload_non_empty`, the values of `/api/v1/observatory/delivery.csv` when the month was frozen. When every month in a period has them, the bundle CSV keeps them and the withholding rule reads them, so the bundle no longer depends on the 366-day delivery feed. When any month in the period lacks them, the bundle uses the 21 export columns for every month and reads deliveries from the delivery feed, and the rebuild deadline in `REPRODUCE.md` applies.

Production monthly freezes start at 2026-10. vet402 does not back-fill freezes for earlier months, so those months cannot appear in a bundle.

The first planned bundle is **2026-Q4** (UTC months 2026-10 through 2026-12). Build it after the 2026-12 monthly freeze is public (after 2027-01-01 00:00 UTC).

### Identifier

Period ids use one of these shapes:

| Shape | Months (UTC) | When to use |
| --- | --- | --- |
| `YYYY-Q1` .. `YYYY-Q4` | Calendar quarter | Default for new bundles while half-years are incomplete |
| `YYYY-H1` | January through June | Only when all six months are frozen |
| `YYYY-H2` | July through December | Only when all six months are frozen |
| `YYYY-MM..YYYY-MM` | Inclusive contiguous range | Custom span (same as `--from` / `--to`) |

Example: `2026-Q4` or `2026-10..2026-12`.

### Files in each bundle

| File | Role |
| --- | --- |
| `vet402-research-ledger-{period}.csv` | Concatenated monthly rows with one header |
| `summary.json` | Period bounds, row count, ledger sha256, per-month freeze digests, `formula_version` |
| `data-dictionary.json` | Column name, meaning, and unit for every CSV column |
| `methodology.json` | Public methodology URL and pinned `formula_version` |
| `monthly-freezes.json` | Each month's `contentSha256`, `frozenAt`, and row count |
| `README.md` | Citation and file index |
| `REPRODUCE.md` | Rebuild steps |
| `SHA256SUMS` | sha256 of every file above |
| `retrieval.json` | Build time and `GET /api/v1/observatory/state` at that time. Not in `SHA256SUMS` |

License: CC BY 4.0 (see `LICENSE-DATA` in the repository).

### Build from public endpoints

```bash
npx tsx scripts/research/package-period.ts 2026-Q4 --fetch
```

Custom span:

```bash
npx tsx scripts/research/package-period.ts --from 2026-10 --to 2026-12 --fetch
```

Options:

- `--origin https://vet402.com` (default)
- `--out dist/research-datasets`
- `--months-dir path/to/months` loads local `{month}.json` fixtures instead of fetching (each file is `{ summary, csvBody, deliveredPurchaseIds }`).
- `--trust-frozen` skips the UTC publication clock (tests only).

`scripts/research/package-half-year.ts` is an alias for `package-period.ts`.

The script never opens a database connection. It calls:

- `GET /api/v1/reports/{month}.json`
- `GET /api/v1/reports/{month}.csv`
- `GET /api/v1/observatory/delivery.csv?days=366` (for delivery ids)
- `GET /api/v1/observatory/state` (with `--fetch`, written to `retrieval.json`)

If a month in the period is not past its publication time yet, the CLI prints `未凍結` and exits 0 without writing files. If a month is past its publication time and still has no public freeze, the CLI names that month and exits 1 without writing files. Freeze that month with `scripts/monthly-freeze.ts` first.

### Verification

1. Re-run the build command and compare printed `ledgerContentSha256` and `fileSha256` with the prior run. Both stay the same for the same frozen months. Only `retrieval.json` changes.

Rebuild within 366 days of the period start. The public delivery feed covers 366 days, so a later rebuild leaves more `resource_key` cells empty and moves the ledger sha256. `REPRODUCE.md` in each bundle prints the date.
2. Check `SHA256SUMS` against on-disk files.
3. Confirm `data-dictionary.json` column names match the CSV header in order.
4. Confirm each `contentSha256` in `monthly-freezes.json` matches `GET /api/v1/reports/{month}.json`.

### Zenodo and DOI

Nothing in this change uploads or registers anything. After owner approval, and only then, an operator may upload the bundle directory to Zenodo under the existing observatory concept or a new deposition. The repository does not store Zenodo tokens. Follow the same manual flow as monthly freezes in `docs/reports-publishing.md`, using files from `dist/research-datasets/{period}/` instead of `dist/reports/{month}/zenodo/`. No automated upload ships in this change.

## Decision regression dataset

### Purpose

When `formula_version` (the published decision rules version) changes, reviewers need a fixed input set and expected recommendations to see what moved. The regression file lives at `tests/fixtures/decision-regression/v1.json`.

### Schema

- `schema`: `vet402.decision-regression/1`
- `formula_version`: must match `DECISION_RULES_VERSION` in `src/lib/decision/rules.ts`
- `cases[]`: each case has `id`, `input` (same shape as `scripts/decide-cli.ts` stdin), and `expected` (`recommendation`, sorted `reason_codes`, `formula_version`)

### Use in tests

`tests/decision-regression-dataset.test.ts` runs every case through `runDecisionRegressionInput` and compares to `expected`. When rules change on purpose, update `v1.json` and bump `formula_version` in the same commit as the rule change.

### Extend

Add cases with new seller or payee fact shapes. Do not put seller names that never delivered into case titles or descriptions. Inputs use the same public fact fields as production decisions, not live database rows.

## Related monthly bundles

Single-month Zenodo and Hugging Face bundles remain in `scripts/reports/package-month.ts` and `docs/reports-publishing.md`. Multi-month research bundles are a separate product with a longer citation window.