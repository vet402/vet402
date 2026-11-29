-- Prepaid lookup packs (one-time Stripe Checkout). Apply before shipping prepaid selling.

CREATE TABLE IF NOT EXISTS prepaid_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  stripe_session_id text NOT NULL,
  price_id text NOT NULL,
  credits integer NOT NULL,
  amount_usd_cents integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  is_own_account boolean NOT NULL DEFAULT false
);

CREATE UNIQUE INDEX IF NOT EXISTS prepaid_purchases_stripe_session_id_unique
  ON prepaid_purchases (stripe_session_id);

CREATE TABLE IF NOT EXISTS prepaid_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  purchase_id uuid NOT NULL REFERENCES prepaid_purchases (id),
  remaining integer NOT NULL CHECK (remaining >= 0),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS prepaid_credits_user_expires_idx
  ON prepaid_credits (user_id, expires_at);