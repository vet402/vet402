import { consumeIpRateLimit, type IpRateLimitResult } from "@/lib/api/ip-rate-limit";

export const PROTECT_SIGNUP_READ402_IP_LIMIT = 12;
export const PROTECT_SIGNUP_READ402_WINDOW_MS = 60_000;

export type Read402IpLimit = (ip: string) => Promise<IpRateLimitResult>;

export const protectSignupRead402IpLimit: Read402IpLimit = (ip) =>
  consumeIpRateLimit(
    `protect-signup-read402-ip:${ip}`,
    PROTECT_SIGNUP_READ402_IP_LIMIT,
    PROTECT_SIGNUP_READ402_WINDOW_MS,
  );