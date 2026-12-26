export function withRwaUsdgLaneOpen<T>(fn: () => T): T {
  const saved = process.env.RWA_USDG_LANE;
  process.env.RWA_USDG_LANE = "open";
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.RWA_USDG_LANE;
    else process.env.RWA_USDG_LANE = saved;
  }
}

export async function withRwaUsdgLaneOpenAsync<T>(fn: () => Promise<T>): Promise<T> {
  const saved = process.env.RWA_USDG_LANE;
  process.env.RWA_USDG_LANE = "open";
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.RWA_USDG_LANE;
    else process.env.RWA_USDG_LANE = saved;
  }
}