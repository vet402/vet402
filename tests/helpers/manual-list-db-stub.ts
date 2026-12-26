import { __setDbForTests } from "@/lib/db/client";

/** DB なしの単体試験で名簿照会が manual_list_unavailable にならないようにする。 */
export function stubManualListDbForUnitTests(): void {
  const resetAt = new Date(Date.now() + 86_400_000);
  const rateLimitRow = [{ bucketKey: "stub", count: 1, resetAt }];
  const selectChain = {
    from: () => ({
      where: () => Promise.resolve([]),
    }),
  };
  const insertChain = {
    values: () => ({
      onConflictDoUpdate: () => ({
        returning: async () => rateLimitRow,
      }),
    }),
  };
  __setDbForTests({
    select: () => selectChain,
    insert: () => insertChain,
    execute: async () => ({ rows: [] }),
  } as never);
}

export function clearManualListDbStub(): void {
  __setDbForTests(null);
}