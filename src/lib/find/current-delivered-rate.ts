// ホームの貼り付け欄（PasteCheck）の「今の率」。/check の delivery から作る（2026-12-08.1）。
// 分母は paid_attempts − result_unseen（202 Accepted・HTTP の答えなしで vet402 が結果を見届けなかった払い）。
// result_unseen の無い古い本文は 0 とみなす。

export type CheckDeliveryCounts = {
  delivery?: { paid_attempts?: number; delivered?: number; result_unseen?: number } | null;
};

/** Delivered over paid attempts minus the ones whose result vet402 did not see. Null when nothing is left to judge. */
export function currentDeliveredRate(check: CheckDeliveryCounts): number | null {
  const paid = check.delivery?.paid_attempts ?? 0;
  const delivered = check.delivery?.delivered ?? 0;
  const unseen = Math.max(0, Math.min(paid, check.delivery?.result_unseen ?? 0));
  const judged = paid - unseen;
  return judged > 0 ? delivered / judged : null;
}
