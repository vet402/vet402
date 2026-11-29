import {
  verdictCardDataFromCheck,
  type VerdictCardData,
} from "@/lib/verdict/card-data";
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { VerdictCardView } from "./VerdictCardView";

/** Server-friendly verdict card from a check API payload. */
export function VerdictCard({
  check,
  checkedUrl,
  checkApiUrl,
  host,
  compact,
}: {
  check: CheckJson;
  checkedUrl: string;
  checkApiUrl: string;
  host?: string;
  compact?: boolean;
}) {
  const data = verdictCardDataFromCheck(check, checkedUrl, checkApiUrl);
  return <VerdictCardView data={data} host={host} compact={compact} />;
}

export function VerdictCardFromData({
  data,
  host,
  compact,
}: {
  data: VerdictCardData;
  host?: string;
  compact?: boolean;
}) {
  return <VerdictCardView data={data} host={host} compact={compact} />;
}