// 結果と「する事」の2列の表。携帯でも2列めが隠れないよう、横に流さず折り返す。
import type { ReactNode } from "react";

export function WhatToDoTable({ head, rows }: { head: readonly string[]; rows: readonly { key: string; result: ReactNode; todo: string }[] }) {
  return (
    <table className="w-full border-b border-hair text-left text-sm">
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h} scope="col" className="py-2 pr-4 align-bottom font-semibold">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="border-t border-hair">
            <td className="w-[36%] py-3 pr-4 align-top">{r.result}</td>
            <td className="py-3 align-top">{r.todo}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
