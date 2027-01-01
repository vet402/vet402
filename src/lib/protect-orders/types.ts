export type ProtectOrdersPublic = {
  window_days: 30;
  environment: "mainnet";
  released: number;
  returned: number;
  payers: number | null;
  returned_reasons: Record<string, number>;
  last_decided_at: string;
  payer_identity: "unverified";
  about: string;
};