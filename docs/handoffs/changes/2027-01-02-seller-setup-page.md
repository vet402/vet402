## 2027-01-02 Seller setup page

`/sellers/setup` is a flag-gated form that posts to `POST /api/v1/sellers/setup` and shows the next setup part plus five part states. Receipt and invoice skip checkboxes map to the API `skip` field. The page and API return 404 until `SELLER_SETUP_ENABLED=true`. A 402 counts as a problem when no offer in it can be recommended to a buyer, so one option on an unknown chain does not. A part that could not be read no longer comes before a part the shop can do now.
