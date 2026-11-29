import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  // layout の template "%s | vet402" が接尾辞を付ける。ここに書くと二重になる（2026-09-02 監査）。
  title: "60-second demo",
  description:
    "One minute: vet402 buys from an x402 endpoint with real USDC on Base, publishes the receipt, and publishes the failures with the same weight.",
};

const SHOTS = [
  ["0:05", "The public x402 catalog vet402 tracks"],
  ["0:13", "One endpoint vet402 bought from: the receipt is on the page"],
  ["0:23", "The same payment on-chain, on Base"],
  ["0:32", "Failures carry the same weight: paid, and nothing settled"],
  ["0:40", "vet402 publishes its own corrections too"],
  ["0:47", "Every aggregate is public JSON: no API key needed"],
];

export default function DemoPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <h1 className="text-[1.75rem] font-semibold tracking-tight">vet402 in 60 seconds</h1>
      <p className="mt-3 text-[0.84375rem] leading-relaxed opacity-80">
        No narration, no slides: every frame is a live page you can open yourself. Recorded 2026-09-03.
      </p>
      <video
        className="mt-8 w-full rounded-lg border"
        src="/vet402-demo.mp4"
        controls
        playsInline
        preload="metadata"
      />
      <ul className="mt-8 space-y-2 text-[0.84375rem]">
        {SHOTS.map(([t, label]) => (
          <li key={t} className="flex gap-3">
            <span className="font-mono opacity-60">{t}</span>
            <span>{label}</span>
          </li>
        ))}
      </ul>
      <p className="mt-8 text-[0.84375rem] opacity-80">
        Check it yourself:{" "}
        {/* 2026-08-26: API のパスは Link ではなく a のままにする（ページではなく
            JSON の実物を開かせたい導線なので、クライアント遷移は誤り）。
            eslint の no-html-link-for-pages はルート判定で誤検知するため、
            この行だけ理由付きで無効化する。ページ2本は Link へ。 */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="underline" href="/api/v1/observatory/state">/api/v1/observatory/state</a> ·{" "}
        <Link className="underline" href="/observatory/methodology">methodology</Link> ·{" "}
        <Link className="underline" href="/accuracy">accuracy ledger</Link>
      </p>
    </main>
  );
}
