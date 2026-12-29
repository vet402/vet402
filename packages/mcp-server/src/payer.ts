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
import { SOLANA_PAYEE_RE, type PayIfTrustedSigner, type PayIfTrustedSvmSigner } from "./pay-if-trusted.js";

export const WALLET_FILE_ENV = "VET402_WALLET_FILE";
export const PAYER_KEY_ENV = "VOUCH_PAYER_PRIVATE_KEY";

/**
 * How to add the one optional library a payer needs, for each way this server is started. An `npx` user has no
 * packages/mcp-server directory to run npm in.
 */
export const VIEM_INSTALL_HINT =
  "The viem library must be installed next to this server. With npx, start it as `/bin/sh -c \"cd ~ && exec npx -y -p viem -p @vet402/mcp-server vet402-mcp\"`. " +
  "With a global install, run `npm install -g viem`. From a clone, run `npm install viem` in packages/mcp-server.";
export const SOLANA_INSTALL_HINT =
  "The @solana/web3.js library must be installed next to this server. With npx, start it as `/bin/sh -c \"cd ~ && exec npx -y -p @solana/web3.js -p @vet402/mcp-server vet402-mcp\"`. " +
  "With a global install, run `npm install -g @solana/web3.js`. From a clone, run `npm install @solana/web3.js` in packages/mcp-server.";

/** Why the wallet named in this server's env cannot pay. `summary` names no path, key or file content. */
export type PayerProblem = { reason: string; summary: string };
export type EvmPayer = { signer: PayIfTrustedSigner | null; problem: PayerProblem | null };

const NOT_SIGNED = "This call signed nothing.";
const RESTORE = "To restore the wallet, run: cd ~ && npx -y vet402@latest wallet restore";
const WALLET_FILE_PROBLEMS: Record<string, string> = {
  wallet_file_missing: `The wallet file named in ${WALLET_FILE_ENV} was not found. ${NOT_SIGNED} The value must be a full path. ${RESTORE}`,
  wallet_file_unsafe:
    `The wallet file named in ${WALLET_FILE_ENV} was not read. ${NOT_SIGNED} ` +
    "It must be a regular file, not a link, that belongs to your user and has the permissions 600 or 400.",
  wallet_file_invalid: `The wallet file named in ${WALLET_FILE_ENV} does not hold one private key. ${NOT_SIGNED} ${RESTORE}`,
  wallet_address_mismatch:
    `The wallet file named in ${WALLET_FILE_ENV} and the wallet.json next to it name different addresses. ${NOT_SIGNED} ${RESTORE}`,
};
const PAYER_CONFLICT: PayerProblem = {
  reason: "payer_conflict",
  summary:
    `${PAYER_KEY_ENV} and ${WALLET_FILE_ENV} do not name the same wallet, so this server uses neither. ${NOT_SIGNED} ` +
    "Remove one of the two from this server's env block.",
};
const WALLET_VIEM_MISSING: PayerProblem = {
  reason: "payer_not_configured",
  summary: `The wallet file was found, but the viem library was not. ${NOT_SIGNED} ${VIEM_INSTALL_HINT}`,
};
const WALLET_SDK_TOO_OLD: PayerProblem = {
  reason: "sdk_too_old",
  summary: `The installed @vet402/sdk cannot read a wallet file. ${NOT_SIGNED} Install a newer @vet402/sdk next to this server.`,
};

type ViemAccount = { address: string; signTypedData: PayIfTrustedSigner["signTypedData"] };

/**
 * **viem はこのパッケージの依存ではない**——MCP サーバに秘密鍵を持たせるのは利用者が明示的に選ぶことなので、
 * 既定のインストールにその能力を含めない。変数指定子で読む（未インストールでもビルドと起動が通る）。
 */
async function signerFromKey(key: string): Promise<PayIfTrustedSigner | null> {
  try {
    const specifier = "viem/accounts";
    const mod = (await import(specifier)) as { privateKeyToAccount(key: string): ViemAccount };
    const account = mod.privateKeyToAccount(key);
    return {
      address: account.address,
      signTypedData: (typedData) => account.signTypedData(typedData),
    };
  } catch {
    return null;
  }
}

/** The signer of `VOUCH_PAYER_PRIVATE_KEY`, or null when the key is not set, is malformed, or viem is not installed. */
async function signerFromEnvKey(env: Record<string, string | undefined>): Promise<PayIfTrustedSigner | null> {
  const key = env[PAYER_KEY_ENV];
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) return null;
  return signerFromKey(key);
}

/**
 * The Base signer this server pays with. Without `VET402_WALLET_FILE` it is the one of `VOUCH_PAYER_PRIVATE_KEY`, as before.
 * With it, the file decides, and an env key that is also set must name the same wallet. A wallet file that cannot be used
 * never falls back to the env key: the owner named the file. A file that merely exists is not used: the env must name it.
 */
export async function resolveEvmPayer(env: Record<string, string | undefined>): Promise<EvmPayer> {
  const path = env[WALLET_FILE_ENV]?.trim() ?? "";
  if (path === "") return { signer: await signerFromEnvKey(env), problem: null };
  const refuse = (problem: PayerProblem): EvmPayer => ({ signer: null, problem });

  let readKey: typeof import("@vet402/sdk/wallet").readWalletKeyFile;
  try {
    readKey = (await import("@vet402/sdk/wallet")).readWalletKeyFile;
  } catch {
    return refuse(WALLET_SDK_TOO_OLD);
  }
  let read: Awaited<ReturnType<typeof readKey>>;
  try {
    read = await readKey(path);
  } catch {
    return refuse(WALLET_VIEM_MISSING);
  }
  if (!read.ok) return refuse({ reason: read.reason, summary: WALLET_FILE_PROBLEMS[read.reason] ?? `The wallet file was not used. ${NOT_SIGNED}` });
  const signer = await signerFromKey(read.privateKey);
  if (signer === null) return refuse(WALLET_VIEM_MISSING);
  // A key that cannot be read as one names no wallet, so it is not the same wallet either.
  if ((env[PAYER_KEY_ENV]?.trim() ?? "") !== "" && (await signerFromEnvKey(env))?.address !== signer.address) return refuse(PAYER_CONFLICT);
  return { signer, problem: null };
}

/** The sentences safe_pay and find_and_pay write for a server without a payer. */
const NO_PAYER_TEXT_RE = /(?:Quotes need a payer too|This server has no payer)[\s\S]*?The key stays on this machine\./;

/** Puts the reason a wallet file was not used in place of `payer_not_configured`. Every other result stays as it is. */
export function withPayerProblem<T extends { reason_codes: string[]; summary: string }>(out: T, problem: PayerProblem | null): T {
  if (problem === null || !out.reason_codes.includes("payer_not_configured")) return out;
  return {
    ...out,
    reason_codes: out.reason_codes.map((code) => (code === "payer_not_configured" ? problem.reason : code)),
    summary: NO_PAYER_TEXT_RE.test(out.summary)
      ? out.summary.replace(NO_PAYER_TEXT_RE, () => problem.summary)
      : `${problem.summary} ${out.summary}`,
  };
}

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
