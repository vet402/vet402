## 2027-01-01 Purchases keep the seller's signed receipt header

- On a paid answer, `Payment-Receipt` and `X-Paxiom-Receipt` are stored whole in `raw_response_meta.responseHeaders`, up to 8,192 characters each. A longer value is left out and only its length is stored.
- The value is the seller's own claim. It changes no status, verdict or public output.
