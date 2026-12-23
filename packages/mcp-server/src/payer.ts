/**
 * Which signer `pay_if_trusted` may use, decided by the shape of the payee (2026-09-15).
 * (English header for judges. The Japanese block below is the same content.)
 *
 * A 0x payee is paid on Base with the EIP-3009 signer built from `VOUCH_PAYER_PRIVATE_KEY` (viem).
 * A base58 payee is paid on Solana with the signer built here from `VOUCH_SOLANA_PAYER_SECRET_KEY`
 * and `SOLANA_RPC_URL` (@solana/web3.js). Neither library is a dependency of this package: an MCP
 * server that can hold a private key is something the operator opts into. When the signer for the
 * payee's rail is missing, `index.ts` withholds the payment target and the tool refuses with
 * `payer_not_configured` — a Solana payee is never paid by the EVM signer, or the reverse.
 */
/**
 * `pay_if_trusted` がどの署名者を使えるか。**payee の形で決まる**（2026-09-15）。
 *
 * 0x の payee は Base で、`VOUCH_PAYER_PRIVATE_KEY`（viem）の EIP-3009 署名者が払う。
 * base58 の payee は Solana で、ここで `VOUCH_SOLANA_PAYER_SECRET_KEY` と `SOLANA_RPC_URL`（@solana/web3.js）
 * から作る署名者が払う。どちらのライブラリもこのパッケージの依存ではない。payee のレールの署名者が
 * 無ければ `index.ts` が支払い先を渡さず、ツールは `payer_not_configured` で拒否する。
 */
import { SOLANA_PAYEE_RE, type PayIfTrustedSvmSigner } from "./pay-if-trusted.js";

/**
 * How to add the one optional library a payer needs, for each way this server is started. An `npx` user has no
 * packages/mcp-server directory to run npm in.
 */
export const VIEM_INSTALL_HINT =
  "The viem library must be installed next to this server. With npx, start it as `npx -y -p viem -p @vet402/mcp-server vet402-mcp`. " +
  "With a global install, run `npm install -g viem`. From a clone, run `npm install viem` in packages/mcp-server.";
export const SOLANA_INSTALL_HINT =
  "The @solana/web3.js library must be installed next to this server. With npx, start it as `npx -y -p @solana/web3.js -p @vet402/mcp-server vet402-mcp`. " +
  "With a global install, run `npm install -g @solana/web3.js`. From a clone, run `npm install @solana/web3.js` in packages/mcp-server.";

/** 触れられたら throw する Solana の署名者。未設定のとき payIfTrusted へ渡す値で、到達しない（EVM の UNCONFIGURED_SIGNER と同じ役）。 */
export const UNCONFIGURED_SVM_SIGNER: PayIfTrustedSvmSigner = {
  address: "11111111111111111111111111111111",
  signTransaction: async () => {
    throw new Error("payer_not_configured");
  },
};

/**
 * この payee に払える署名者が設定されているか。**署名者の中身には触らない**（null かどうかだけ）。
 * payee が無い（支払い先を渡していない）呼び出しは従来どおり EVM の署名者で見る。
 */
export function payerConfiguredFor(payee: unknown, evmSigner: unknown, svmSigner: unknown): boolean {
  if (typeof payee === "string" && SOLANA_PAYEE_RE.test(payee)) return svmSigner !== null;
  return evmSigner !== null;
}

/**
 * Solana の署名者を作る。鍵は `solana-keygen` の JSON 配列か base64（本番 L1 の `loadSolanaKeypair` と同じ 2 形）。
 * 鍵・RPC・web3.js のどれかが欠ければ null（fail-closed）。**鍵の値は例外にもログにも出さない。**
 */
export async function resolveSvmPayer(
  secretKey: string | undefined,
  rpcUrl: string | undefined,
): Promise<{ signer: PayIfTrustedSvmSigner; rpcUrl: string } | null> {
  const raw = secretKey?.trim() ?? "";
  const rpc = rpcUrl?.trim() ?? "";
  if (raw === "" || !/^https?:\/\//.test(rpc)) return null;
  try {
    // 変数指定子。web3.js を静的依存にしない（未インストールでもビルドと起動が通る・viem と同じ手）。
    const specifier = "@solana/web3.js";
    const web3 = (await import(specifier)) as {
      Keypair: {
        fromSecretKey(secret: Uint8Array): Promise<{ publicKey: { toBase58(): string }; secretKey: Uint8Array }>;
      };
    };
    const secret = raw.startsWith("[")
      ? Uint8Array.from(JSON.parse(raw) as number[])
      : Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
    const keypair = await web3.Keypair.fromSecretKey(secret);
    const signer: PayIfTrustedSvmSigner = {
      address: keypair.publicKey.toBase58(),
      // SDK の `svmAccountFromKeypair` と同じ形。SDK をここで値として import すると、拒否経路でも SDK が
      // 評価される（pay-if-trusted.ts の第3層が崩れる）ので写す。
      signTransaction: async (tx) => {
        const signable = tx as typeof tx & { sign?: (signers: unknown[]) => void | Promise<void> };
        if (typeof signable.sign !== "function") throw new Error("invalid_svm_transaction: expected a VersionedTransaction");
        await signable.sign([keypair]);
        return tx;
      },
    };
    return { signer, rpcUrl: rpc };
  } catch {
    return null;
  }
}
