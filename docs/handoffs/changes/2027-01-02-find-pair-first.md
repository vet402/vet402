## 2027-01-02 Put the seller with the asked currency pair first in find

In free find and the MCP tool find_x402_sellers, an exchange rate job with one or two uppercase currency codes now puts a listing whose URL query holds them before other listings that fit as well, as in from=USDT&to=NGN for "USDT to NGN rate".
When two codes are named, USD and its stablecoins can stand in for each other, and such a listing comes after the exact pair. A job that names one dollar code alone, or three or more codes, keeps its order. The paid search keeps its order.
