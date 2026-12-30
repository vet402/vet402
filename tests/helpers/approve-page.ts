// 承認ページの部品（ApproveWallet）を本物のまま jsdom に描き、ボタンを押すための道具。
import { JSDOM } from "jsdom";
import type { EthProvider } from "../../src/lib/wallet/eip1193";
import { announceWallets, type AnnouncedWallet } from "./metamask-wallet";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://vet402.com/approve/test", pretendToBeVisual: true });
const g = globalThis as unknown as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
for (const k of ["HTMLElement", "Node", "Event", "MouseEvent"] as const) g[k] = dom.window[k];
g.self = dom.window;
g.IS_REACT_ACT_ENVIRONMENT = true;

export type ApprovePageProps = {
  id: string;
  payTo: string;
  amount: string;
  eip3009Nonce: string;
  actionToken: string;
  expiresAtMs: number;
  serverNowMs: number;
  status?: string;
  /** 省いたら Base。 */
  network?: string;
  baseListed?: boolean;
};

export async function openApprovePage(props: ApprovePageProps, eth: EthProvider | null, announced: AnnouncedWallet[] = []) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { default: ApproveWallet } = await import("../../src/app/approve/[id]/ApproveWallet");
  const win = dom.window as unknown as { ethereum?: EthProvider };
  if (eth) win.ethereum = eth;
  else delete win.ethereum;
  const stopAnnouncing = announceWallets(dom.window as unknown as typeof globalThis, announced);
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => root.render(React.createElement(ApproveWallet, { status: "pending", network: "eip155:8453", ...props })));

  const button = (label: string) =>
    ([...host.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.textContent?.trim() === label) ?? null;
  const text = () => host.textContent ?? "";
  const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? null;
  const until = async (pred: () => boolean, label: string, ms = 8_000) => {
    // 試験は Date.now を進めることがある（署名の窓を開いたままにする場面）。待つ上限は進まない時計で測る。
    const end = performance.now() + ms;
    while (!pred()) {
      if (performance.now() > end) throw new Error(`timed out waiting for ${label}. The page says: ${text()}`);
      await React.act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    }
  };
  const press = async (label: string) => {
    const b = button(label);
    if (!b) throw new Error(`no button "${label}". The page says: ${text()}`);
    if (b.disabled) throw new Error(`"${label}" is disabled. The page says: ${text()}`);
    await React.act(async () => b.click());
  };
  const act = (fn: () => void) => React.act(async () => fn());
  const close = async () => {
    await React.act(async () => root.unmount());
    host.remove();
    stopAnnouncing();
  };
  return { host, button, text, alertText, until, press, act, close };
}
