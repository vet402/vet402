## 2027-01-02 Read the facts that the seller setup plan needs

`gatherSellerSetup` builds the input of `sellerSetup` for one URL and method from readers the caller passes in. A reader that throws or returns another shape leaves that part unread. When history cannot be read, the terms are unread too, because their time comes from history. Named fields go on, and other text a reader returned does not. Receipts and invoice pages are not read while they are closed.
`readSellerSetupHistory` reads the last public purchase and the time the current offers were first seen. It counts every row of the URL, because a URL can have a second row after its wallet changed. When no record shows the current offers as the latest, they count as new at this read.
The setup API and its page use them, and both are off.
