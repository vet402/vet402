import { Fragment } from "react";

/** エラー文。長い語は `_` の後で折る（<wbr> なので、写した文字は変わらない）。 */
export function ErrorText({ text }: { text: string }) {
  return (
    <span className="[overflow-wrap:anywhere]">
      {text.split(/(?<=_)/).map((part, i) => (
        <Fragment key={i}>
          {i > 0 ? <wbr /> : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}
