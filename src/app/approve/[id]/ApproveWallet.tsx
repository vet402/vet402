"use client";

import { useCallback, useMemo, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { BASE_CHAIN_ID } from "@/lib/x402/base-usdc";
import { BASE_USDC, BASE_USDC_EIP712_NAME, BASE_USDC_EIP712_VERSION } from "@/lib/observatory/x402-payer";
import { APPROVAL_AUTH_VALID_BEFORE_SEC } from "@/lib/approve/constants";

type Props = {
  id: string;
  payTo: string;
  amount: string;
  status: string;
};

type EthProvider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

function provider(): EthProvider | null {
  if (typeof window === "undefined") return null;
  const eth = (window as Window & { ethereum?: EthProvider }).ethereum;
  return eth ?? null;
}

export default function ApproveWallet({ id, payTo, amount, status }: Props) {
  const [account, setAccount] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(status === "approved" || status === "rejected");

  const typedData = useMemo(() => {
    const nonce = `0x${crypto.getRandomValues(new Uint8Array(32)).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "")}`;
    const now = Math.floor(Date.now() / 1000);
    const validBefore = now + APPROVAL_AUTH_VALID_BEFORE_SEC;
    return {
      nonce,
      message: {
        from: account ?? "0x0000000000000000000000000000000000000000",
        to: payTo,
        value: amount,
        validAfter: String(now),
        validBefore: String(validBefore),
        nonce,
      },
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
          { name: "verifyingContract", type: "address" },
        ],
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      domain: {
        name: BASE_USDC_EIP712_NAME,
        version: BASE_USDC_EIP712_VERSION,
        chainId: BASE_CHAIN_ID,
        verifyingContract: BASE_USDC,
      },
      primaryType: "TransferWithAuthorization" as const,
    };
  }, [account, payTo, amount]);

  const connect = useCallback(async () => {
    const eth = provider();
    if (!eth) {
      setMessage("No browser wallet found (EIP-1193).");
      return;
    }
    setBusy(true);
    try {
      const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      setAccount(accounts[0]?.toLowerCase() ?? null);
      setMessage(null);
    } catch {
      setMessage("Wallet connection was rejected.");
    } finally {
      setBusy(false);
    }
  }, []);

  const sign = useCallback(async () => {
    const eth = provider();
    if (!eth || !account) return;
    setBusy(true);
    setMessage(null);
    try {
      const msg = { ...typedData.message, from: account };
      const signature = await eth.request({
        method: "eth_signTypedData_v4",
        params: [account, JSON.stringify({ ...typedData, message: msg })],
      });
      const res = await fetch(`/api/approve/${encodeURIComponent(id)}/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          signature,
          authorization: msg,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { code?: string };
      if (!res.ok) {
        setMessage(json.code ?? "approval_failed");
        return;
      }
      setDone(true);
      setMessage("Approved. The agent can read the payment header with get_payment_approval.");
    } catch {
      setMessage("Signing or submission failed.");
    } finally {
      setBusy(false);
    }
  }, [account, id, typedData]);

  const reject = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/approve/${encodeURIComponent(id)}/reject`, { method: "POST" });
      if (res.ok) {
        setDone(true);
        setMessage("Rejected.");
      } else {
        setMessage("Could not reject (maybe already decided).");
      }
    } finally {
      setBusy(false);
    }
  }, [id]);

  if (status !== "pending" || done) {
    return message ? (
      <p className="doc-note" role="status">
        {message}
      </p>
    ) : null;
  }

  return (
    <div className="mt-6 flex flex-col gap-3">
      <p className="doc-p">Connect a browser wallet on Base. vet402 never sees your private key.</p>
      {!account ? (
        <button type="button" className={buttonClass()} disabled={busy} onClick={() => void connect()}>
          Connect wallet
        </button>
      ) : (
        <>
          <p className="doc-p text-sm">Connected: {account}</p>
          <button type="button" className={buttonClass()} disabled={busy} onClick={() => void sign()}>
            Approve payment
          </button>
        </>
      )}
      <button type="button" className={buttonClass({ variant: "secondary" })} disabled={busy} onClick={() => void reject()}>
        Reject
      </button>
      {message ? (
        <p className="doc-note" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}