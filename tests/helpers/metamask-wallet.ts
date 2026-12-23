// ============================================================
// MetaMask と同じ規則で断る・署名する、財布の代役（2026-12-23）。画面の試験用。
//
// 規則の出所（2026-12-23 に公開のソースを読んだ）:
//   署名    MetaMask/core packages/signature-controller/src/utils/validation.ts
//           … domain.chainId が今のチェーンと違えば `Provided chainId "8453" must match the active chainId "1"` で断る。
//   ハッシュ @metamask/eth-sig-util の signTypedData（V4）。本物をそのまま呼ぶ（types.EIP712Domain に無い欄は落ちる）。
//   切替    MetaMask/metamask-extension app/scripts/lib/rpc-method-middleware/handlers/
//           switch-ethereum-chain.ts と ethereum-chain-utils.ts の switchChain
//           … チェーンはサイトごと。許可済みのチェーンへは確認の窓を出さずに替わる。許可が無ければ1回だけ窓を出す。
//             財布が知らないチェーンは 4902。
// 本物の MetaMask ではない。窓の見た目・携帯のアプリ・ハードウェアの財布は、この代役では分からない。
// ============================================================
import { SignTypedDataVersion, TYPED_MESSAGE_SCHEMA, signTypedData } from "@metamask/eth-sig-util";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import type { EthProvider } from "../../src/lib/wallet/eip1193";

type Window = "connect" | "network" | "add_network" | "signature" | "accounts";

export type MetaMaskLikeOptions = {
  keys: Hex[];
  /** このサイトで選ばれているチェーン。本物の既定は Ethereum。 */
  chain?: number;
  /** 財布に登録済みのチェーン。 */
  known?: number[];
  /** このサイトに許可済みのチェーン（切り替えの窓が出ない）。 */
  permitted?: number[];
  /** 開いた窓ごとに、利用者が断るか。 */
  decline?: (window: Window) => boolean;
  /** 署名の窓が開いている間に起きること（時間がたつ、口座を替える）。 */
  whileSigning?: () => void | Promise<void>;
  events?: boolean;
  picker?: boolean;
  /** 最初からこのサイトに口座を見せている。 */
  connected?: boolean;
  /** 要求が財布に届いた時に、答える前に起きること。 */
  onRequest?: (method: string) => void | Promise<void>;
  /** eth_getCode の答え（既定は、この財布が読ませない）。 */
  code?: string;
  /** 切り替えに答えた後、この回数だけ eth_chainId が前のチェーンを答える。 */
  chainLag?: number;
  /** 署名の v を 27/28 でなく 0/1 で返す（一部のハードウェアの財布）。 */
  zeroV?: boolean;
};

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });

export function metamaskLikeWallet(options: MetaMaskLikeOptions) {
  const accounts = options.keys.map((key) => ({ key, address: privateKeyToAccount(key).address.toLowerCase() }));
  const known = new Set(options.known ?? [1, 8453]);
  const permitted = new Set(options.permitted ?? [options.chain ?? 1]);
  const windows: Window[] = [];
  const calls: string[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let chain = options.chain ?? 1;
  let selected = 0;
  let connected = options.connected ?? false;
  let lag = 0;
  let oldChain = chain;

  const emit = (event: string, payload: unknown) => [...(listeners.get(event) ?? [])].forEach((l) => l(payload));
  const shared = () => (connected ? [accounts[selected]!.address] : []);
  const ask = (window: Window) => {
    windows.push(window);
    if (options.decline?.(window)) throw fail(4001, "MetaMask: User rejected the request.");
  };
  const moveTo = (next: number) => {
    if (next === chain) return;
    oldChain = chain;
    lag = options.chainLag ?? 0;
    chain = next;
    emit("chainChanged", `0x${next.toString(16)}`);
  };

  async function request({ method, params }: { method: string; params?: unknown[] }): Promise<unknown> {
    calls.push(method);
    await options.onRequest?.(method);
    await Promise.resolve();
    switch (method) {
      case "eth_accounts":
        return shared();
      case "eth_requestAccounts":
        if (!connected) {
          ask("connect");
          connected = true;
          emit("accountsChanged", shared());
        }
        return shared();
      case "wallet_requestPermissions":
        if (options.picker === false) throw fail(-32601, "The method does not exist / is not available.");
        ask("accounts");
        selected = (selected + 1) % accounts.length;
        connected = true;
        emit("accountsChanged", shared());
        return [{ parentCapability: "eth_accounts" }];
      case "eth_chainId":
        return `0x${(lag-- > 0 ? oldChain : chain).toString(16)}`;
      case "eth_getCode":
        if (options.code === undefined) throw fail(-32601, "The method does not exist / is not available.");
        return options.code;
      case "wallet_switchEthereumChain": {
        const want = parseInt((params?.[0] as { chainId: string }).chainId, 16);
        if (want === chain) return null;
        if (!known.has(want)) throw fail(4902, `Unrecognized chain ID "0x${want.toString(16)}". Try adding the chain using wallet_addEthereumChain first.`);
        if (!permitted.has(want)) {
          ask("network");
          permitted.add(want);
        }
        moveTo(want);
        return null;
      }
      case "wallet_addEthereumChain": {
        const want = parseInt((params?.[0] as { chainId: string }).chainId, 16);
        ask("add_network");
        known.add(want);
        permitted.add(want);
        moveTo(want);
        return null;
      }
      case "eth_signTypedData_v4": {
        const [from, json] = params as [string, string];
        const signer = accounts.find((a) => a.address === from.toLowerCase());
        if (!signer || !shared().includes(signer.address)) throw fail(4100, "The requested account and/or method has not been authorized by the user.");
        const data = JSON.parse(json) as { types: Record<string, unknown>; domain: { chainId?: number | string } };
        for (const field of TYPED_MESSAGE_SCHEMA.required) {
          if (!(field in data)) throw fail(-32603, "Data must conform to EIP-712 schema. See https://git.io/fNtcx.");
        }
        const want = Number(data.domain.chainId);
        if (want && want !== chain) throw fail(-32603, `Provided chainId "${want}" must match the active chainId "${chain}"`);
        windows.push("signature");
        await options.whileSigning?.();
        if (options.decline?.("signature")) throw fail(4001, "MetaMask Message Signature: User denied message signature.");
        const signature = signTypedData({ privateKey: Buffer.from(signer.key.slice(2), "hex"), data: data as never, version: SignTypedDataVersion.V4 });
        return options.zeroV ? `${signature.slice(0, -2)}0${parseInt(signature.slice(-2), 16) - 27}` : signature;
      }
      default:
        throw fail(-32601, `The method "${method}" does not exist / is not available.`);
    }
  }

  const eth: EthProvider = {
    request,
    ...(options.events === false
      ? {}
      : {
          on: (event: string, listener: (payload: unknown) => void) => {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)!.add(listener);
          },
          removeListener: (event: string, listener: (payload: unknown) => void) => listeners.get(event)?.delete(listener),
        }),
  };

  return {
    eth,
    windows,
    calls,
    addresses: accounts.map((a) => a.address),
    chain: () => chain,
    listenerCount: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    /** 利用者が財布の中で口座を替える。 */
    selectAccount(index: number) {
      selected = index;
      emit("accountsChanged", shared());
    },
    /** 利用者が財布の中でこのサイトのチェーンを替える。 */
    selectChain: moveTo,
    disconnect() {
      connected = false;
      emit("accountsChanged", []);
    },
  };
}


export type AnnouncedWallet = { name: unknown; eth: EthProvider; uuid?: string; icon?: string };

/** 財布の拡張が EIP-6963 で名乗る形。今すぐ1回と、ページが聞くたびに名乗る。戻り値で止める。 */
export function announceWallets(win: typeof globalThis, wallets: AnnouncedWallet[]): () => void {
  const announce = () => {
    wallets.forEach((w, i) => {
      const detail = Object.freeze({ info: { uuid: w.uuid ?? `uuid-${i}`, name: w.name, icon: w.icon ?? "data:,", rdns: `test.wallet${i}` }, provider: w.eth });
      win.dispatchEvent(new win.CustomEvent("eip6963:announceProvider", { detail }));
    });
  };
  win.addEventListener("eip6963:requestProvider", announce);
  announce();
  return () => win.removeEventListener("eip6963:requestProvider", announce);
}
