// 2026-12-08.1: 結果を見届けていない行（settled の 202 Accepted で取りに行って届いていない・HTTP の答えなし）は
// 「届かなかった残り」の N に入れず、別の文で数える（l1.byChain[].settledResultUnseen・古いキャッシュでは 0）。
export function chainHeldLines(input: {
  settled: number;
  delivered: number;
  inconclusiveSettled: number;
  settledResultUnseen?: number;
}): string[] {
  const lines: string[] = [];
  const unseen = Math.max(0, input.settledResultUnseen ?? 0);
  if (input.inconclusiveSettled > 0) {
    lines.push(
      "Held counts settled purchases whose paid request then got an HTTP status from 400 to 499. vet402 holds these rather than counting them against the seller, because a 4xx can come from a request vet402 formed wrongly. They are left out of the Delivered denominator.",
    );
  }
  if (unseen > 0) {
    lines.push(
      `vet402 did not see the result of ${unseen} settled purchase${unseen === 1 ? "" : "s"}: a 202 Accepted whose result URL vet402 has not fetched and found complete with a result beyond status words, or no HTTP status before vet402 stopped waiting. They are not counted as not delivered and are left out of the Delivered denominator.`,
    );
  }
  if (input.inconclusiveSettled > 0) {
    const other = input.settled - input.delivered - input.inconclusiveSettled - unseen;
    if (other > 0) {
      lines.push(`The other ${other} settled purchases that are not delivered got a 5xx or an empty body.`);
    }
    lines.push("The methodology gives the rule.");
  }
  return lines;
}
