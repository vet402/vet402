-- 2026-12-12: 購入 3a985482-da77-4fce-ac04-1540e62ae33d を 1 行だけ settled にする。
-- owner が本番で流す。アプリからは流さない。
--
-- 事実（公開の日の記録とチェーンの読み）:
--   行は Solana・30000・settle_failed・tx なし・attempted_at 2026-12-10T00:00:59Z・
--   pay_to は所有者 CWJdBXpfaARqqWA6XrDXsVGVcZMM8rMcQbSfLqFwNeqc。
--   チェーンでは払い元 34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z から
--   transferChecked 30000（USDC）が 2026-12-10T00:01:21Z（slot 479590541）に入っている。
--   tx 5yuDvJ2K91xvX5CnJFbH59sdkE47VuSdtdizWV9wd9hBkuspzPGy5S8bvSjEKNs51QJALKhjoskmxMmuoi7HykdJ
--   宛先トークン口座 Gipfs84gPheg45JjsUwPTxdmnjAsEmztVV48Z9N1QUeq は、その所有者の USDC ATA。
--   memo 86fc34889cfdcecc98685390192b63fe（Solana の auth_nonce の形）。
--
-- なぜ cron が直していないか:
--   recover-late は decided / tries 上限 / 拒否した tx の行を選ばない。選んでも先に settle_claimed と書き、
--   照合器は tx の無い settle_failed を読まない。公開の行は tx なしの settle_failed のまま。
--   payer-reconcile は未記録の本数を数えるだけで、購入の status を書かない。
--
-- 封印した日の規則（anchors.ts・purchase-receipt-store.ts）:
--   ledger_anchors.sealed_payload と root は書き換えない。検算は封印したバイト列のまま通る。
--   今の行は ?view=current。受領証は発行 cron が、今の状態で新しい証を足し、supersedes に前の sha を入れる。
--   issued_at は発行の今であり、2026-12-10 には戻さない。この SQL は受領証を書かない（署名鍵が要る）。
--
-- ガード: auth_nonce がチェーンの memo と一致するときだけ書く。0 行なら例外で戻す。
-- 一致しない行を、額だけで settled にしない。
--
-- 適用: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-12-solana-late-settle-3a985482.sql

BEGIN;

WITH prior AS (
  SELECT id
  FROM x402_l1_purchases
  WHERE id = '3a985482-da77-4fce-ac04-1540e62ae33d'::uuid
    AND status = 'settle_failed'
    AND tx_hash IS NULL
    AND network = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
    AND payer = '34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z'
    AND pay_to = 'CWJdBXpfaARqqWA6XrDXsVGVcZMM8rMcQbSfLqFwNeqc'
    AND amount_units = '30000'
    AND lower(btrim(auth_nonce)) = '86fc34889cfdcecc98685390192b63fe'
    AND NOT EXISTS (
      SELECT 1 FROM x402_l1_purchases o
      WHERE o.id <> x402_l1_purchases.id
        AND o.tx_hash IS NOT NULL
        AND o.network IS NOT DISTINCT FROM x402_l1_purchases.network
        AND lower(o.tx_hash) = lower('5yuDvJ2K91xvX5CnJFbH59sdkE47VuSdtdizWV9wd9hBkuspzPGy5S8bvSjEKNs51QJALKhjoskmxMmuoi7HykdJ')
    )
  FOR UPDATE
),
upd AS (
  UPDATE x402_l1_purchases pu
  SET status = 'settled',
      tx_hash = '5yuDvJ2K91xvX5CnJFbH59sdkE47VuSdtdizWV9wd9hBkuspzPGy5S8bvSjEKNs51QJALKhjoskmxMmuoi7HykdJ',
      settlement_verified = true,
      settlement_verified_at = now(),
      settlement_verify_reason = NULL,
      settlement_block_number = 479590541,
      raw_response_meta = coalesce(
            CASE WHEN jsonb_typeof(pu.raw_response_meta) = 'object' THEN pu.raw_response_meta ELSE '{}'::jsonb END,
            '{}'::jsonb
          )
          || jsonb_build_object(
               'settlementBlockTime', '2026-12-10T00:01:21.000Z',
               'lateSettlement', jsonb_strip_nulls(jsonb_build_object(
                 'source', 'owner_sql',
                 'note', 'Solana transferChecked 30000 USDC; destination token account is the USDC ATA of pay_to; memo matches auth_nonce. sealed_payload was not rewritten',
                 'priorStatus', 'settle_failed',
                 'txHash', '5yuDvJ2K91xvX5CnJFbH59sdkE47VuSdtdizWV9wd9hBkuspzPGy5S8bvSjEKNs51QJALKhjoskmxMmuoi7HykdJ',
                 'matchedBy', 'authorization_nonce'
               ))
             )
  FROM prior
  WHERE pu.id = prior.id
  RETURNING pu.id
)
INSERT INTO correction_log (subject_type, subject_id, level, before, after, reason)
SELECT 'purchase',
       prior.id::text,
       'l1',
       jsonb_build_object('status', 'settle_failed', 'txHash', NULL),
       jsonb_build_object(
         'status', 'settled',
         'txHash', '5yuDvJ2K91xvX5CnJFbH59sdkE47VuSdtdizWV9wd9hBkuspzPGy5S8bvSjEKNs51QJALKhjoskmxMmuoi7HykdJ',
         'blockNumber', '479590541'
       ),
       'settlement_backfill'
FROM prior
WHERE EXISTS (SELECT 1 FROM upd);

DO $$
DECLARE
  n int;
BEGIN
  SELECT count(*) INTO n
  FROM x402_l1_purchases
  WHERE id = '3a985482-da77-4fce-ac04-1540e62ae33d'::uuid
    AND status = 'settled'
    AND tx_hash = '5yuDvJ2K91xvX5CnJFbH59sdkE47VuSdtdizWV9wd9hBkuspzPGy5S8bvSjEKNs51QJALKhjoskmxMmuoi7HykdJ';
  IF n <> 1 THEN
    RAISE EXCEPTION 'purchase 3a985482-da77-4fce-ac04-1540e62ae33d was not settled (auth_nonce did not match the memo, or the row changed). Do not drop the guard.';
  END IF;
END $$;

COMMIT;
