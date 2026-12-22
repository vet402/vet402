"use client";

import { useCallback, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { BASE_CHAIN_ID } from "@/lib/x402/base-usdc";
import { BASE_USDC, BASE_USDC_EIP712_NAME, BASE_USDC_EIP712_VERSION } from "@/lib/observatory/x402-payer";
import { APPROVAL_AUTH_VALID_BEFORE_SEC } from "@/lib/approve/constants";
import { browserEthProvider, ethRequestAccounts, type EthProvider } from "@/lib/wallet/eip1193";

type Props = {
  id: string;
  payTo: string;
  amount: string;
  status: string;
  eip3009Nonce: string | null;
  actionToken: string | null;
};

function provider(): EthProvider | null {
  return browserEthProvider();
}

export default function ApproveWallet({ id, payTo, amount, status, eip3009Nonce, actionToken }: Props) {
  const [account, setAccount] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(status === "approved" || status === "rejected");

  // Built at sign time, not during render: the validity window starts when the person clicks.
  const buildTypedData = useCallback((now: number) => {
    const nonce = eip3009Nonce ?? `0x${"00".repeat(32)}`;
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
  }, [account, payTo, amount, eip3009Nonce]);

  const connect = useCallback(async () => {
    const eth = provider();
    if (!eth) {
      setMessage("No browser wallet found (EIP-1193).");
      return;
    }
    setBusy(true);
    try {
      setAccount(await ethRequestAccounts(eth));
      setMessage(null);
    } catch {
      setMessage("Wallet connection was rejected.");
    } finally {
      setBusy(false);
    }
  }, []);

  const sign = useCallback(async () => {
    const eth = provider();
    if (!eth || !account || !actionToken || !eip3009Nonce) return;
    setBusy(true);
    setMessage(null);
    try {
      // Before asking for a signature: stop EIP-7702 delegated and contract wallets (and stop when the code is unreadable).
      const check = await fetch(`/api/approve/${encodeURIComponent(id)}/wallet-check`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: account, action_token: actionToken }),
      });
      const checked = (await check.json().catch(() => ({}))) as { ok?: boolean; code?: string; reason?: string };
      if (!check.ok || checked.ok !== true) {
        setMessage(checked.reason ?? checked.code ?? "wallet_check_failed");
        return;
      }
      const typedData = buildTypedData(Math.floor(Date.now() / 1000));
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
          action_token: actionToken,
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
  }, [account, actionToken, eip3009Nonce, id, buildTypedData]);

  const reject = useCallback(async () => {
    if (!actionToken) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/approve/${encodeURIComponent(id)}/reject`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action_token: actionToken }),
      });
      if (res.ok) {
        setDone(true);
        setMessage("Rejected.");
      } else {
        setMessage("Could not reject (maybe already decided).");
      }
    } finally {
      setBusy(false);
    }
  }, [actionToken, id]);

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
          <button
            type="button"
            className={buttonClass()}
            disabled={busy || !actionToken || !eip3009Nonce}
            onClick={() => void sign()}
          >
            Approve payment
          </button>
        </>
      )}
      <button
        type="button"
        className={buttonClass({ variant: "secondary" })}
        disabled={busy || !actionToken}
        onClick={() => void reject()}
      >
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