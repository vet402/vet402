# L2 answer verification (offline)

Status: F16 (2026-11-29). vet402 records `l2_answer_verified` and `l2_answer_mismatch` on payer decisions. Recommendation and public score weights stay unchanged until a later review enables `L2_ANSWER_AFFECTS_RECOMMENDATION`.

## What vet402 checks

L2 schema checks ask whether a delivered JSON body carries the keys the output declaration names. L2 answer checks ask whether the body matches an answer vet402 can compute locally from the same inputs vet402 already stored on the purchase row.

vet402 uses:

- The purchase row challenge document and catalog output declaration
- Stored query and body hashes and the reconstructed paid inputs
- The stored response head and byte length (complete bodies only)
- `raw_response_meta.l2.responseHash` when present

vet402 does not open new HTTP requests and does not buy again.

## In scope

An endpoint is in scope when the challenge document or catalog carries `extensions.vet402.answer` with one of these kinds:

| kind | Meaning |
|------|---------|
| `echo` | Scalar inputs must reappear unchanged in the JSON body. With `fields`, each named field must be present and equal. Without `fields`, a value that differs is reported as `not_checked`, not as a mismatch, because a seller may normalize it |
| `sha256_hex` | One output field must equal the SHA-256 hex digest of one input string |
| `mul` | One output number must equal the product of two numeric inputs |
| `scale` | One output number must equal one numeric input times a fixed factor (unit conversion) |

Sent inputs must match the declaration vet402 recorded (`requestQuerySha256` / `requestBodySha256`). If vet402 cannot prove which inputs were sent, the check is `not_checked` and no answer reason code is added.

## How values are compared

- Fields are read by name, so key order in the body does not matter. Extra fields such as timestamps or request ids are ignored.
- Numbers match within a relative tolerance of one part in a billion, so float noise such as 0.1 times 3 is not a mismatch.
- A number the seller rounded is accepted, whatever rule it uses for a half. A value matches when it is within half a unit of its last printed digit. If the exact answer is 16.09344, then 16.09, 16.1 and 16 all match. 16.08 does not. If the exact answer is 2.5, both 2 and 3 match.
- Inputs are proven before the body is read. A body that is not JSON is left to the L2 schema check and is `not_checked` here.
- A bare JSON value (such as `6`, or a digest string) is compared when the recipe has exactly one answer.
- Strings are compared after trimming, without regard to case. A hex digest in upper case matches the same digest in lower case.

## Out of scope

vet402 does not attempt answer verification when:

- No `extensions.vet402.answer` block is present
- The stored body is longer than the saved head or was cut off (`body_over_cap`, read errors)
- The recipe kind is unknown
- The answer needs paid external APIs, live market data, or chain state beyond the purchase row
- The recipe needs randomness, wall-clock time, or seller-specific secrets vet402 does not store

## Decision surface

When in scope and the outcome is `verified` or `mismatch`, `/api/v1/check` and related decision routes may add `l2_answer_verified` or `l2_answer_mismatch` and an `l2_answer` object. Effect is informational (`none`) in the reason code table. Neutrality rules in `docs/economic-capture-design.md` apply: the same record and codes are visible to keyed and key-less readers.

## Limits

False negatives are expected early: only explicit recipes are checked, and most listings declare none. False positives are guarded by requiring provable inputs and complete stored bodies. Operators should watch mismatch rates before enabling recommendation impact.

The recipe comes from the seller's own 402 or catalog entry. A verified result means the body agrees with that declaration and the inputs vet402 sent. It does not show that the declared formula is the right one for the business. Any seller on any chain can declare a recipe, and the same rules apply to every seller.

As of 2026-11-29 no listing in the catalog declares `extensions.vet402.answer`, so no decision carries these codes yet.
