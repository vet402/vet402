import CodeBlock from "@/components/docs/CodeBlock";
import type { ApiDocEndpoint } from "@/lib/docs/api-endpoints-data";
import { apiEndpointId } from "@/lib/docs/api-endpoints-data";
import {
  apiDocCurl,
  apiDocResponseCode,
  apiDocTypescript,
} from "@/lib/docs/api-endpoint-examples";
import styles from "./ApiEndpointExamplePanel.module.css";

/**
 * Request (curl, optional TypeScript) and response JSON for one API doc endpoint.
 * Language tabs use radio inputs and CSS :has only (no client JavaScript).
 */
export default function ApiEndpointExamplePanel({ ep }: { ep: ApiDocEndpoint }) {
  const id = apiEndpointId(ep);
  const curl = apiDocCurl(ep);
  const typescript = apiDocTypescript(ep);
  const labelBase = `${ep.method} ${ep.path}`;

  return (
    <div className="space-y-3">
      <div>
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-brand-lift">Request</p>
        {typescript ? (
          <div className={styles.root}>
            <input
              type="radio"
              name={`${id}-req-lang`}
              id={`${id}-curl`}
              defaultChecked
              className={`${styles.srInput} ${styles.curlInput}`}
            />
            <input
              type="radio"
              name={`${id}-req-lang`}
              id={`${id}-ts`}
              className={`${styles.srInput} ${styles.tsInput}`}
            />
            <div className={styles.tabRow}>
              <label htmlFor={`${id}-curl`} className={`${styles.tab} ${styles.tabCurl}`}>
                curl
              </label>
              <label htmlFor={`${id}-ts`} className={`${styles.tab} ${styles.tabTs}`}>
                TypeScript
              </label>
            </div>
            <div className={`${styles.panel} ${styles.panelCurl}`}>
              <CodeBlock code={curl} label={`curl request for ${labelBase}`} className="border-0" />
            </div>
            <div className={`${styles.panel} ${styles.panelTs}`}>
              <CodeBlock code={typescript} label={`TypeScript request for ${labelBase}`} className="border-0" />
            </div>
          </div>
        ) : (
          <CodeBlock code={curl} label={`curl request for ${labelBase}`} />
        )}
      </div>

      <div>
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-brand-lift">
          {ep.responseHeading ?? "Response"}
        </p>
        {ep.responseNote ? <p className="mb-2 text-brand">{ep.responseNote}</p> : null}
        <CodeBlock code={apiDocResponseCode(ep)} label={`Response for ${labelBase}`} />
      </div>
    </div>
  );
}