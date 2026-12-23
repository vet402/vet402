## 2026-12-23 承認ページを本物の MetaMask で最後まで払えるようにする

- **何を**: `/approve/[id]` が、Approve を1回押すだけで財布を Base へ切り替え、続けて署名を頼む。使えない財布（EIP-7702 の委任・コントラクト・残高不足）は接続した直後に理由と次の手を出し、Approve を押せなくする。口座とチェーンの変更に画面が付いていく。失敗の文を原因ごとに分けた。残り時間を出す。売り手枠の画面（`SellerPlanBrowserPay`）にも、口座の変更・サーバーの時刻・原因ごとの文・コントラクトの財布の停止を入れた。
- **なぜ**: 12/23 にオーナーが本物の MetaMask で2回止まった。MetaMask は `domain.chainId` と今のチェーンが違う署名を断る（MetaMask/core `signature-controller` の `validation.ts`）のに、画面が切り替えを頼んでいなかった。
- **直した不具合（画面の先）**: (1) ヘッダの `accepted` に `maxTimeoutSeconds` が無く、標準の v2 の売り手（`@x402/core`）が "No matching payment requirements" で断る形だった。(2) v1 の 402 にも v2 のヘッダを返していた。(3) `validAfter` が端末の時計の今で、進んだ時計だと USDC が「まだ有効でない」と断る。(4) 財布の確認に2分を超えてかけると、サーバーが正しい署名を断っていた。(5) `v` が 0/1 の署名はサーバーを通るが、USDC の契約が断る。(6) Permit2 の accept を先に選ぶと、払えない署名になっていた。
- **影響**: サーバーの検査で広げたのは `validAfter` の下限だけ（120 秒 → 1,200 秒前まで。0 は今も断る）。`validBefore` の上限・額・宛先・nonce・1回だけ渡す決まりは同じ。`wallet-check` の答えに `server_time` と `funded` が増えた。`sign` に `authorization_expired` が増えた。DB の列は変えていない。devDependencies に `@metamask/eth-sig-util`（ISC・試験だけで使う）を足した。
- **独立点検の後に直したもの（同日）**: 財布の拡張が2つ以上ある人は、名前つきの一覧から選ぶ（EIP-6963・両方の画面）。残り 60 秒を切ったヘッダは渡さず、作り直しを案内する（`authorization_ran_out_unreturned`）。渡さなかった印は「`payment_header_value` があって `payment_header_name` が無い行」で、列は足していない。署名を受ける残りは 30 秒から 120 秒に上げた。402 の accept は書かれたまま返す（4,096 バイトまで。超えたら承認を作る前に断る）。Status は画面が持ち、承認や却下と同時に変わる。売り手枠の署名の時間の上限は 300 秒から 900 秒（402 が短く書けばそちら）。`contract_wallet_not_supported` の文を足した。
- **EIP-7702 の委任がある財布**: 動きは変えていない（承認ページは止める・売り手枠は止めない）。USDC は委任先の ERC-1271 に聞くので、通るかは委任先しだい。
