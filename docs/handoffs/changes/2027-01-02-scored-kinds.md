## 2027-01-02 A second kind of question for the scored buyer
- `packages/sdk/src/scored-buyer/kind.ts` holds what one kind knows: the look of a subject, its time zone, the window and the next date to buy, the range of a value, and how a shop's answer is read. Weather moved to `kinds/temp-max.ts` and keeps its records, hashes and payment keys.
- `kinds/fx-reference.ts` is the euro reference rate of the European Central Bank for USD, JPY and GBP. `ecbAnswer` reads the text of the bank's XML file. It fetches nothing and trades nothing.
- One folder holds one kind. A record of another kind stops a run with `history_of_another_kind`, and settings that mix two kinds stop it with `stations_of_two_kinds`. Both stop before a shop is asked or paid.
- Not exported, and nothing on the site calls it.
- `examples/scored-forecast-buyer` takes one config for weather or exchange rates. `observe-ecb.ts` downloads the bank's 90-day file from its fixed address with its own fetch, apart from the one that pays.
