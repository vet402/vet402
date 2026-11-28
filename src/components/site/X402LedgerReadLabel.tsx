type Props = { readAt: string };

/** Compact doc-head ledger read time (shared by x402 AEO pages and tests). */
export function X402LedgerReadLabel({ readAt }: Props) {
  const label = `${readAt.slice(0, 16).replace("T", " ")} UTC`;
  return (
    <span>
      Ledger read <time dateTime={readAt}>{label}</time>
    </span>
  );
}