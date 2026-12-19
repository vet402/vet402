# verify_mandate decision table (P3-1)

評価順（この表の行順）: 形式 → 署名と発行者 → 日時 → 失効の取得 → nonce → origin → 予算（none / zk） → 返金性。

規則:
- 確かめていない欄は `null`。失敗した段より後の欄も `null`。
- zk を検証できないとき `within_budget` は `null`。
- `disclosure_mode: minimal` かつ `proof_system: none` では、上限を隠したまま vet402 は上限内かを確かめられない。`within_budget` は `null`、`valid` は `false`、`reason_code` は `mandate_budget_unverified`。一致しても `true` にしない。
- `within_budget` を `true` にできるのは、実際の範囲証明の検証器が受理したときだけ。仕様の `disclosure_mode` は `minimal` と `zk_range_proof` だけで、上限を開示するモード名は無い（SPEC_GAP）。
- `budget_commitment` は発行者だけが持つ 32 バイト salt を含む `keccak256(abi.encode(nonce, salt, max))`。salt は mandate にも応答にも載せない。salt 無しの `keccak256(abi.encode(nonce, max))` は公開値から上限を総当たりできる。
- 返金性を確かめる手段が無い chain では `requires_refundability` は `null`（`false` と言わない）。
- `reason_code` は公開契約の一覧だけ。仕様にも公開契約にも無かった値は SPEC_GAP として公開契約へ足す。
- nonce は origin と予算より先に「使用済みか」を見る。公開 verify は読むだけで消費しない。消費は支払い経路（この差分では試験からの consumeMandateNonce）だけ。
- 仕様: `spec_v2.2.md` §4.4 779〜898 行、§1.2 58 行。

SPEC_GAP（仕様の応答 enum 880〜891 に無い。公開契約へ足す）:
- `mandate_datetime_invalid`（837〜838 の date-time を解釈できない）
- `mandate_not_yet_valid`（`issued_at` が未来。884 の expired とは別）
- `mandate_budget_unverified`（§1.2 58 行は上限内の検証を求めるが、minimal は上限を隠す。887 の exceeded は不一致のときに偽）
- `mandate_nonce_reused`（789 の nonce 拘束。885 の revoked とは別）
- `mandate_nonce_check_unavailable`（789。nonce ストアが読めない）
- 応答の `requires_refundability` を `boolean | null` にする（879 は boolean のみ。未確認を false にしない）
- 応答の `retryable`（863〜893 に欄が無い。失効取得不能と nonce 確認不能だけ true）

| id | stage | case | valid | revoked | within_budget | origin_allowed | requires_refundability | reason_code | retryable | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| FMT-1 | format | request fails mandate.v1 or verify input schema | false | null | null | null | null | invalid_mandate_input | false | spec §4.4 843-861. MCP maps verifyMandate `{error:invalid_input}` to invalid_mandate_input |
| SIG-1 | signature_issuer | EIP-712 signature does not recover | false | null | null | null | null | mandate_signature_invalid | false | spec §4.4 787 issuer signature, 886 |
| SIG-2 | signature_issuer | production issuer check is fail-closed (no principal on mandate.v1) | false | null | null | null | null | mandate_signature_invalid | false | spec §4.4 784 ERC-1271, 797-839 no principal address. SPEC_GAP |
| SIG-3 | signature_issuer | recovered signer is the delegate (self-sign) | false | null | null | null | null | mandate_signature_invalid | false | spec §4.4 821 delegate_agent is not the issuer |
| SIG-4 | signature_issuer | chain_id is not eip155 so refundability and EIP-712 cannot be checked | false | null | null | null | null | mandate_signature_invalid | false | spec §4.4 818 chain_id pattern allows non-EVM. 879 refundability unverified stays null |
| DT-1 | datetime | issued_at or expires_at is not a finite date-time | false | null | null | null | null | mandate_datetime_invalid | false | SPEC_GAP. spec §4.4 837-838, enum 880-891 has no datetime_invalid |
| DT-2 | datetime | issued_at is after checked_at | false | null | null | null | null | mandate_not_yet_valid | false | SPEC_GAP. spec §4.4 837. 884 expired is a different event |
| DT-3 | datetime | checked_at is at or after expires_at | false | null | null | null | null | mandate_expired | false | spec §4.4 838, 884 |
| REV-1 | revocation | https list fetch returns unavailable | false | null | null | null | null | revocation_check_unavailable | true | spec §4.4 789 fail-closed, 890 |
| REV-2 | revocation | https list is unsigned or fails list verify | false | null | null | null | null | revocation_check_unavailable | true | spec §4.4 833 https_signed_list. SPEC_GAP: list schema and key are unspecified. Fail closed |
| REV-3 | revocation | revocation_source.kind is onchain_erc7710 | false | null | null | null | null | revocation_check_unavailable | true | spec §4.4 833. SPEC_GAP: no on-chain adapter. Fail closed 789 |
| REV-4 | revocation | nonce is on the verified revocation list | false | true | null | null | null | mandate_revoked | false | spec §4.4 789, 885 |
| NONCE-1 | nonce | chain_id plus nonce was already consumed | false | false | null | null | null | mandate_nonce_reused | false | SPEC_GAP. spec §4.4 789 nonce plus chain_id. 885 revoked is a different event |
| NONCE-2 | nonce | nonce store throws or cannot be read | false | false | null | null | null | mandate_nonce_check_unavailable | true | SPEC_GAP. spec §4.4 789. Response schema 863-893 has no retryable field |
| ORIG-1 | origin | target_origin hash does not match allowed_origins_hash | false | false | null | false | null | mandate_origin_disallowed | false | spec §4.4 826, 888 |
| ORIG-2 | origin | allowed_origins_hash is null | false | false | null | false | null | mandate_origin_disallowed | false | spec §4.4 826 null means no origin is allowed |
| BUD-N1 | budget_none | minimal plus proof_system none cannot verify the hidden cap | false | false | null | true | null | mandate_budget_unverified | false | SPEC_GAP. spec §1.2 58 asks within cap. §4.4 787 names Salted Keccak plus issuer signature. Minimal hides the cap, so within_budget stays null even when a commitment is present |
| BUD-N2 | budget_none | minimal plus proof_system none and requested amount differs from any checkable cap | false | false | null | true | null | mandate_budget_unverified | false | SPEC_GAP. spec §1.2 58 asks within cap. Minimal hides the cap. 887 exceeded is false for an under-cap mismatch |
| BUD-Z1 | budget_zk | zk_range_proof cannot be verified and requested amount is within the hidden cap | false | false | null | true | null | mandate_zk_proof_invalid | false | spec §4.4 785-788 groth16 selected, no verification key. 889. Unverified budget stays null |
| BUD-Z2 | budget_zk | zk_range_proof cannot be verified and requested amount is over the hidden cap | false | false | null | true | null | mandate_zk_proof_invalid | false | spec §4.4 889. Cap is not observed without a verifier, so within_budget stays null |
| BUD-Z3 | budget_zk | injected verifier accepts the proof and requested amount is over the cap | false | false | false | true | null | mandate_budget_exceeded | false | spec §4.4 887. Reachable only when a range-proof verifier is present |
| BUD-Z4 | budget_zk | disclosure_mode and proof_system disagree | false | false | null | true | null | mandate_zk_proof_invalid | false | spec §4.4 822-823. Unverified budget stays null |
| BUD-Z5 | budget_zk | injected range-proof verifier accepts and requested amount is within the cap | true | false | true | true | true | mandate_valid | false | spec §4.4 785-788. within_budget true only when a range-proof verifier is present. Spec has no disclosure_mode that reveals the cap |
| REF-1 | refundability | range-proof verifier accepted on eip155 and signed requires_refundability is false | true | false | true | true | false | mandate_valid | false | spec §4.4 809, 879. EVM signed field is the refundability check. Reachable only after a range-proof verifier accepts |

機械可読の写し: `tests/fixtures/mandate-verify-decision-table.json`。試験は md と json の行が一致すること、および各行の応答がこの表どおりであることを見る。表は実装に合わせて変えない。
