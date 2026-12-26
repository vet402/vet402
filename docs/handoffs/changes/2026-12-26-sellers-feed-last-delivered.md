## 2026-12-26 sellers.json に、最後に届いた購入のチェーン・払い先・取引を足す

- 足した欄: last_delivered_network_30d・last_delivered_pay_to_30d・last_delivered_tx_30d。last_delivered_at_30d と同じ 1 件の購入の値だけを出す。1 つでも欠ければ 3 つとも null。
- チェーンを足した理由: 行の network は掲載のチェーンで、払ったチェーンと違う行がある。取引だけを出すと、別のチェーンで引かれる。
- 既存の欄・行数・並び・ライセンス・as_of は変えない。同じ url・method・network の掲載が 2 行になるのは今までどおり（購入は 1 件が 1 つの掲載にだけ付く）で、読み方を docs に足した。
- tests/delivery-sellers.pg.test.ts は、払い先が答えのどこにも出ないことを見ていた。払い先と取引は export.csv と記録頁で公開済みの値なので、last_delivered_pay_to_30d の 1 欄にだけ出ることを見る形へ変えた。nonce・payer・届かなかった購入の取引が出ないことは今までどおり見る。
- export.csv の説明に、vet402-solana の台帳を写した購入を含まないことを足した（動きは変えない）。
