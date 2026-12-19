# Solana payment golden bytes (origin/main)

`golden.json` is the signed transaction bytes produced by **real** `buildSolanaPaymentTransaction`, `buildSvmPaymentTransaction`, and the MPP fee-sponsored pull shape from `tests/mpp-fee-sponsor-1130.test.ts` on a pinned `origin/main` commit (see `originMainCommit` in the JSON and `ORIGIN_MAIN_COMMIT` in `generate-golden.mts`).

Regenerate (clean `origin/main` worktree, no symlinked `node_modules`):

```bash
git worktree add ../vouch-origin-main-fixture-gen origin/main
cd ../vouch-origin-main-fixture-gen && npm ci && npm run sdk:build
cp ../vouch-wt-d4/tests/fixtures/solana-payment-origin-main-golden/generate-golden.mts tests/fixtures/solana-payment-origin-main-golden/
./node_modules/.bin/tsx tests/fixtures/solana-payment-origin-main-golden/generate-golden.mts
cp tests/fixtures/solana-payment-origin-main-golden/golden.json ../vouch-wt-d4/tests/fixtures/solana-payment-origin-main-golden/
git worktree remove ../vouch-origin-main-fixture-gen
```

`tests/solana-payment-main-v3-parity.test.ts` compares HEAD (web3 v3) against this file. SPL ATA/TransferChecked still use `tests/fixtures/solana-web3-v1-oracle` (first CI run runs `npm ci` inside that fixture).