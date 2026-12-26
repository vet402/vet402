// 申し込みの受け口の文。フォーム（画面の側）と POST /api/v1/waitlist の両方が使う。
/**
 * waitlist_entries は (email, interest) で 1 行。2 通目は書かれない（route の onConflictDoNothing）。
 * 書けたかどうかを答えで分けると、他人のメールが載っているかを誰でも試せる。だから、どちらの時も同じ文で両方の場合を言う。
 */
export const WAITLIST_ONE_PER_ADDRESS =
  "vet402 keeps one request of each kind per email address. A second one from the same address is not added.";
export const WAITLIST_ASK_AGAIN = "To ask again or to name another host, write to support@vet402.com.";
