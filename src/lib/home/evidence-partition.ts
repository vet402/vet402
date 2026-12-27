import type { ObservatoryStats } from "@/lib/observatory/reader";

/** True when the four L1 buckets sum to settled (same identity as tests/pmf85-r4-acceptance). */
export function l1PartitionSumsToSettled(l1: ObservatoryStats["l1"]): boolean {
  const { settled, delivered, settledNotDelivered, settledResultUnseen, inconclusiveSettled } = l1;
  return settledNotDelivered + settledResultUnseen + inconclusiveSettled + delivered === settled;
}