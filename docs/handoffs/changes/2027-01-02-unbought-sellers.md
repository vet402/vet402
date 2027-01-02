## 2027-01-02 SDK: a limit for payments without a matching record

`vet402BeforeSign`, `vet402BeforePaymentHook` and `vet402OnPaymentRequested` take `unboughtSellers` with a network, an asset, an amount for one payment and a total.
With it, a listed seller that vet402 has not bought from yet can be paid inside the limit. Unlisted URLs and failed reads count toward the same limit.
The amount is reserved as the last step before the signature and is not given back. Without the setting the hooks answer as before.
