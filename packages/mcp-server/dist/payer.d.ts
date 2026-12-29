/**
 * Which signer `pay_if_trusted` may use, decided by the shape of the payee (2026-09-15).
 * (English header for judges. The Japanese block below is the same content.)
 *
 * A 0x payee is paid on Base with the EIP-3009 signer built from `VOUCH_PAYER_PRIVATE_KEY` or from the
 * wallet file named in `VET402_WALLET_FILE` (viem).
 * A base58 payee is paid on Solana with the signer built here from `VOUCH_SOLANA_PAYER_SECRET_KEY`
 * and `SOLANA_RPC_URL` (@solana/web3.js). Neither library is a dependency of this package: an MCP
 * server that can hold a private key is something the operator opts into. When the signer for the
 * payee's rail is missing, `index.ts` withholds the payment target and the tool refuses with
 * `payer_not_configured` — a Solana payee is never paid by the EVM signer, or the reverse.
 */
/**
 * `pay_if_trusted` がどの署名者を使えるか。**payee の形で決まる**（2026-09-15）。
 *
 * 0x の payee は Base で、`VOUCH_PAYER_PRIVATE_KEY` か `VET402_WALLET_FILE` のファイル（viem）の EIP-3009 署名者が払う。
 * base58 の payee は Solana で、ここで `VOUCH_SOLANA_PAYER_SECRET_KEY` と `SOLANA_RPC_URL`（@solana/web3.js）
 * から作る署名者が払う。どちらのライブラリもこのパッケージの依存ではない。payee のレールの署名者が
 * 無ければ `index.ts` が支払い先を渡さず、ツールは `payer_not_configured` で拒否する。
 */
import { type PayIfTrustedSigner, type PayIfTrustedSvmSigner } from "./pay-if-trusted.js";
export declare const WALLET_FILE_ENV = "VET402_WALLET_FILE";
export declare const PAYER_KEY_ENV = "VOUCH_PAYER_PRIVATE_KEY";
/**
 * How to add the one optional library a payer needs, for each way this server is started. An `npx` user has no
 * packages/mcp-server directory to run npm in.
 */
export declare const VIEM_INSTALL_HINT: string;
export declare const SOLANA_INSTALL_HINT: string;
/** Why the wallet named in this server's env cannot pay. `summary` names no path, key or file content. */
export type PayerProblem = {
    reason: string;
    summary: string;
};
export type EvmPayer = {
    signer: PayIfTrustedSigner | null;
    problem: PayerProblem | null;
};
/**
 * The Base signer this server pays with. Without `VET402_WALLET_FILE` it is the one of `VOUCH_PAYER_PRIVATE_KEY`, as before.
 * With it, the file decides, and an env key that is also set must name the same wallet. A wallet file that cannot be used
 * never falls back to the env key: the owner named the file. A file that merely exists is not used: the env must name it.
 */
export declare function resolveEvmPayer(env: Record<string, string | undefined>): Promise<EvmPayer>;
/** Puts the reason a wallet file was not used in place of `payer_not_configured`. Every other result stays as it is. */
export declare function withPayerProblem<T extends {
    reason_codes: string[];
    summary: string;
}>(out: T, problem: PayerProblem | null): T;
/** 触れられたら throw する Solana の署名者。未設定のとき payIfTrusted へ渡す値で、到達しない（EVM の UNCONFIGURED_SIGNER と同じ役）。 */
export declare const UNCONFIGURED_SVM_SIGNER: PayIfTrustedSvmSigner;
/**
 * この payee に払える署名者が設定されているか。**署名者の中身には触らない**（null かどうかだけ）。
 * payee が無い（支払い先を渡していない）呼び出しは従来どおり EVM の署名者で見る。
 */
export declare function payerConfiguredFor(payee: unknown, evmSigner: unknown, svmSigner: unknown): boolean;
/**
 * Solana の署名者を作る。鍵は `solana-keygen` の JSON 配列か base64（本番 L1 の `loadSolanaKeypair` と同じ 2 形）。
 * 鍵・RPC・web3.js のどれかが欠ければ null（fail-closed）。**鍵の値は例外にもログにも出さない。**
 */
export declare function resolveSvmPayer(secretKey: string | undefined, rpcUrl: string | undefined): Promise<{
    signer: PayIfTrustedSvmSigner;
    rpcUrl: string;
} | null>;
