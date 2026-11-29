/** Paid seller change notifications (allow-list webhooks). Off unless PAID_CHANGE_NOTIFY=1. */
export function paidChangeNotifyEnabled(): boolean {
  return process.env.PAID_CHANGE_NOTIFY === "1";
}