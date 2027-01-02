## 2027-01-02 One run of a scored buyer, and the folder it remembers in

- `packages/sdk/src/scored-buyer/history-file.ts` keeps purchases, forecasts, anchors, answers and reviews in one folder. One record is one file, made with `link` and never changed or removed. A purchase starts as `in_flight`, an open outcome can become known, and a known one stays.
- `run-day.ts` does what `nextDayActions` says, with the payment, the settlement, the anchor and the weather answer passed in. It stores a purchase before it pays, and it never pays a stored purchase again. An outcome that is not clear is `unknown` at the full amount and ends the buying of that UTC day.
- The tests stop the process between any two steps and run eight processes at once.
- No page, command or server uses it yet.

verified: unit, integration (files and processes on one disk)
