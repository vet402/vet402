export type AnchorSignerRow = {
  readonly address: string;
  readonly firstDay: string | null;
  readonly lastDay: string | null;
  readonly fromNonce: number;
  readonly fromBlock: number | null;
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function addDay(day: string): string {
  const t = Date.parse(`${day}T12:00:00Z`) + 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function dayBefore(day: string): string {
  const t = Date.parse(`${day}T12:00:00Z`) - 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function validateAnchorSigners(list: readonly AnchorSignerRow[]): void {
  if (list.length === 0) throw new Error("anchor signer list is empty");
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i]!;
    if (!/^0x[0-9a-fA-F]{40}$/.test(row.address)) throw new Error(`anchor signer ${i} address is invalid`);
    if (row.firstDay !== null && !DAY_RE.test(row.firstDay)) throw new Error(`anchor signer ${i} firstDay is invalid`);
    if (row.lastDay !== null && !DAY_RE.test(row.lastDay)) throw new Error(`anchor signer ${i} lastDay is invalid`);
    if (!Number.isInteger(row.fromNonce) || row.fromNonce < 0) throw new Error(`anchor signer ${i} fromNonce is invalid`);
    if (i > 0) {
      const prev = list[i - 1]!;
      if (prev.lastDay === null) throw new Error(`anchor signer ${i - 1} lastDay must be set when another signer follows`);
      if (row.firstDay === null) throw new Error(`anchor signer ${i} firstDay is required after a bounded signer`);
      if (row.firstDay !== addDay(prev.lastDay)) throw new Error(`gap or overlap between anchor signers ${i - 1} and ${i}`);
    } else if (row.firstDay !== null && !DAY_RE.test(row.firstDay)) {
      throw new Error("anchor signer 0 firstDay is invalid");
    }
    if (i < list.length - 1 && row.lastDay === null) throw new Error(`anchor signer ${i} lastDay must be set before the last row`);
    if (i === list.length - 1 && row.lastDay !== null) throw new Error("the last anchor signer lastDay must be null");
  }
}

function rangeOf(row: AnchorSignerRow, index: number, list: readonly AnchorSignerRow[]): { from: string; to: string } {
  const from = row.firstDay ?? (index === 0 ? "0000-01-01" : (() => {
    const prev = list[index - 1]!;
    return prev.lastDay === null ? "0000-01-01" : addDay(prev.lastDay);
  })());
  const to = row.lastDay ?? "9999-12-31";
  return { from, to };
}

/** 日 D を受け持つ刻む財布の行。一覧が重なる・隙間があると validate で落ちる。 */
export function anchorSignerFor(day: string, list: readonly AnchorSignerRow[] = ANCHOR_SIGNERS): AnchorSignerRow {
  validateAnchorSigners(list);
  if (!DAY_RE.test(day)) throw new Error(`invalid day ${day}`);
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i]!;
    const { from, to } = rangeOf(row, i, list);
    if (day >= from && day <= to) return row;
  }
  throw new Error(`no anchor signer owns day ${day}`);
}

/** /commitments と API が出す「今の刻む財布」（一覧の最後の行）。 */
export function commitmentsAnchorSigner(list: readonly AnchorSignerRow[] = ANCHOR_SIGNERS): string {
  validateAnchorSigners(list);
  return list[list.length - 1]!.address;
}

export const ANCHOR_SIGNERS: readonly AnchorSignerRow[] = [
  {
    address: "0xd9dEe7E9382a73b365845CC8A989DF26b2386354",
    firstDay: null,
    lastDay: null,
    fromNonce: 117,
    fromBlock: 67_690_658,
  },
];

validateAnchorSigners(ANCHOR_SIGNERS);