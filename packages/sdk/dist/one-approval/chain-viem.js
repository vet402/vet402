import { TransactionReceiptNotFoundError, erc20Abi, getAddress, parseAbi, parseEventLogs, } from "viem";
import { PERMIT2_ADDRESS } from "./constants.js";
const PERMIT2_ABI = parseAbi([
    "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);
const TRANSFER = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
/**
 * Reads and sends through viem. `walletClient` holds the spender's account. `confirmations` counts the block
 * of the transaction itself, so 1 is the lowest.
 */
export function chainOf(input) {
    const { publicClient, walletClient, confirmations } = input;
    const terms = { ...input.terms };
    if (typeof confirmations !== "bigint" || confirmations < 1n)
        throw new Error("confirmations_below_one");
    const token = getAddress(terms.token);
    const owner = getAddress(terms.owner);
    const spender = getAddress(terms.spender);
    return {
        async readAllowances() {
            const blockNumber = await publicClient.getBlockNumber();
            const [permit, erc20AllowanceToPermit2, ownerBalance] = await Promise.all([
                publicClient.readContract({
                    address: PERMIT2_ADDRESS,
                    abi: PERMIT2_ABI,
                    functionName: "allowance",
                    args: [owner, token, spender],
                    blockNumber,
                }),
                publicClient.readContract({
                    address: token,
                    abi: erc20Abi,
                    functionName: "allowance",
                    args: [owner, PERMIT2_ADDRESS],
                    blockNumber,
                }),
                publicClient.readContract({
                    address: token,
                    abi: erc20Abi,
                    functionName: "balanceOf",
                    args: [owner],
                    blockNumber,
                }),
            ]);
            return {
                permit2Amount: permit[0],
                permit2ExpirationSec: BigInt(permit[1]),
                erc20AllowanceToPermit2,
                ownerBalance,
            };
        },
        async send(call) {
            const account = walletClient.account;
            if (!account)
                throw new Error("wallet_without_account");
            if (getAddress(call.from) !== getAddress(account.address))
                throw new Error("send_from_mismatch");
            for (const client of [publicClient, walletClient]) {
                if ((await client.getChainId()) !== terms.chain_id)
                    throw new Error("chain_mismatch");
            }
            const tx = { account, to: getAddress(call.to), data: call.data };
            const nonce = await publicClient.getTransactionCount({ address: account.address, blockTag: "pending" });
            // A transaction that would revert throws here and is never sent.
            const gas = await publicClient.estimateGas({ ...tx, nonce });
            // The hash is returned at once: waiting here could lose it. The chain is checked above.
            return await walletClient.sendTransaction({ ...tx, nonce, gas: (gas * 5n) / 4n, chain: null });
        },
        async receiptOf(tx) {
            let receipt;
            try {
                receipt = await publicClient.getTransactionReceipt({ hash: tx });
            }
            catch (e) {
                // An endpoint that does not answer says nothing about the transaction.
                if (e instanceof TransactionReceiptNotFoundError)
                    return "not_found";
                throw e;
            }
            const head = await publicClient.getBlockNumber();
            if (head - receipt.blockNumber + 1n < confirmations)
                return "not_found";
            return receipt.status === "success" ? "success" : "reverted";
        },
        async movedUnits(tx, move) {
            try {
                const receipt = await publicClient.getTransactionReceipt({ hash: tx });
                const tokenAddr = getAddress(move.token);
                const from = getAddress(move.from);
                const to = getAddress(move.to);
                const logs = parseEventLogs({ abi: TRANSFER, logs: receipt.logs }).filter((l) => getAddress(l.address) === tokenAddr && getAddress(l.args.from) === from && getAddress(l.args.to) === to);
                return logs.reduce((n, l) => n + l.args.value, 0n);
            }
            catch {
                return "unknown";
            }
        },
    };
}
