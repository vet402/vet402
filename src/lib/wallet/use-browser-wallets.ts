"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { watchBrowserWallets, type BrowserWallet } from "@/lib/wallet/eip1193";

/**
 * The wallets in this browser and the one this page works with. With one wallet, that is the one and nothing is asked.
 * With several, `wallet` stays null until the person picks. Every wallet request on a page must go to `wallet.provider`.
 */
export function useBrowserWallets() {
  const [wallets, setWallets] = useState<BrowserWallet[]>([]);
  const [picked, pick] = useState<BrowserWallet | null>(null);
  const finder = useRef<ReturnType<typeof watchBrowserWallets> | null>(null);

  useEffect(() => {
    const started = watchBrowserWallets(setWallets);
    finder.current = started;
    return () => {
      started.stop();
      finder.current = null;
    };
  }, []);

  /** Looks again, for a wallet that loaded after the page. */
  const find = useCallback((): BrowserWallet[] => {
    const now = finder.current?.refresh() ?? [];
    setWallets(now);
    return now;
  }, []);

  const wallet = picked ?? (wallets.length === 1 ? wallets[0]! : null);
  return { wallets, wallet, picked, pick, find };
}
