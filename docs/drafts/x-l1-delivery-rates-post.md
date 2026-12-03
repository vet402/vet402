# X post template: three L1 delivered-share denominators (draft only, do not post)

Replace placeholders from a single GET https://vet402.com/api/v1/observatory/state read. Cite `retrievedAt` (UTC). Do not invent numbers.

---

Three ways to read vet402's L1 delivery share from the same ledger (retrieved {RETRIEVED_AT_UTC}):

1. {DELIVERED}/{ATTEMPTS} attempts → {DELIVERED_OF_ATTEMPTS_PCT}% (held and awaiting re-read stay in the denominator)
2. {DELIVERED}/{NOT_HELD} attempts not held → {DELIVERED_OF_NOT_HELD_PCT}%
3. {DELIVERED}/{FINAL_OUTCOME} with a final outcome → {DELIVERED_OF_FINAL_OUTCOME_PCT}%

Fields: `l1Rates` on https://vet402.com/api/v1/observatory/state  
Table: https://vet402.com/observatory/state

---

Mapping (JSON paths):

- `l1.delivered` → numerator for all three
- `l1Rates.denominators.attempts` → ATTEMPTS
- `l1Rates.denominators.notHeld` → NOT_HELD
- `l1Rates.denominators.finalOutcome` → FINAL_OUTCOME
- `l1Rates.deliveredOfAttemptsPct` → DELIVERED_OF_ATTEMPTS_PCT
- `l1Rates.deliveredOfNotHeldPct` → DELIVERED_OF_NOT_HELD_PCT
- `l1Rates.deliveredOfFinalOutcomePct` → DELIVERED_OF_FINAL_OUTCOME_PCT
- `retrievedAt` → RETRIEVED_AT_UTC