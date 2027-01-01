## 2027-01-02 Send the payment identifier on every chain

- When a 402 marks `payment-identifier` as required, vet402's own purchases on Solana, XRPL, Stellar and Hedera now carry one, as Base and the other EVM chains already did.
- The identifier is a random value drawn and checked before signing. If the seller's rule cannot be met, the purchase stops there with `payment_identifier_unbuildable` and its reservation is released.
- verified: integration
