## 2027-01-02 Seller setup route (off)

`POST /api/v1/sellers/setup` takes one URL and method and answers with the state of each setup part and the next one to do. It answers 404 until `SELLER_SETUP_ENABLED=true`.
The shop is read once without a payment, and the read counts against the same limits as the other unpaid read for sellers.
The Protect registration has no time for one shop in the public registry, and an invoice page has no column for a listed URL. Both stay `unread` while their own pages are on.
