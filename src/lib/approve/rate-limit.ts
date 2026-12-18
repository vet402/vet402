import { ipCounterKey } from "@/lib/decision/lookup-caller";
import { hashIp } from "@/lib/observatory/record-subscriptions";

export const APPROVE_REQUEST_PER_MIN = 10;
export const APPROVE_SIGN_PER_MIN = 30;

export function approveRequestRateLimitKey(ip: string): string {
  return `approve_request:${hashIp(ipCounterKey(ip))}`;
}

export function approveSignRateLimitKey(ip: string): string {
  return `approve_sign:${hashIp(ipCounterKey(ip))}`;
}