import CodeBlock from "@/components/docs/CodeBlock";
import { TableScroll } from "@/components/site/TableScroll";
import {
  AUTHORIZATION_RESULT_TABLE_HEAD,
  AUTHORIZATION_RESULT_TABLE_ROWS_PLAIN,
  AUTHORIZATION_STATE_HEAD_CURL,
  AUTHORIZATION_STATE_HEAD_NOTE,
} from "@/lib/x402/asked-pages-head";

export function AskedAuthorizationHead() {
  return (
    <div className="space-y-4">
      <CodeBlock code={AUTHORIZATION_STATE_HEAD_CURL} label="authorizationState on Base USDC (finalized block)" />
      <TableScroll label="Read authorizationState on a finalized block">
        <table className="doc-table w-full">
          <thead>
            <tr>
              {AUTHORIZATION_RESULT_TABLE_HEAD.map((h) => (
                <th key={h} className="text-left">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {AUTHORIZATION_RESULT_TABLE_ROWS_PLAIN.map((row) => (
              <tr key={row[0]}>
                <td>{row[0]}</td>
                <td>{row[1]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="doc-p">{AUTHORIZATION_STATE_HEAD_NOTE}</p>
    </div>
  );
}