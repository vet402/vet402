## 2027-01-02 Two functions copy values from bought answers into a text, and check the copy later

- `packages/sdk/src/quote-check.ts`: `fillQuotes` puts values from response bodies into a template, `checkQuotes` compares the text, the stored value and the body again, `formatQuoteSources` writes one footnote line per quote. A number keeps the characters the body used.
- A match says the quoted characters equal the characters at that place in that body, and that the body has the stored hash. It does not say that the body is right, or that the sentence around the value is right.
- Numbers outside the quotes are refused, or listed in `unquoted_numbers` when the caller allows them. The scan knows digits and a list of number words in English and Japanese. A number written another way passes. At most 10,000 such numbers are read.
- `extractSurfaceNumbers` in `role-decision.ts` is now shared inside the package. Its rules did not change.
- Nothing imports `quote-check.ts` yet. It is not in the package exports, the CLI or the public docs.

verified: unit
