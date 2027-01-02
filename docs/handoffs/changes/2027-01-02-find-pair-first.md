## 2027-01-02 Put the seller with the asked currency pair first in find

In free find and the MCP tool find_x402_sellers, an exchange rate job with currency codes now puts a listing whose URL query names that pair first, as in from=USDT&to=NGN for "USDT to NGN rate".
When the job says USD and the URL has a US dollar stablecoin, or the other way round, the listing comes right after an exact pair. The paid search keeps its order.
