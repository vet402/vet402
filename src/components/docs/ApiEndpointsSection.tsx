import CodeBlock from "@/components/docs/CodeBlock";
import DocBodySection from "@/components/docs/DocBodySection";
import { apiDocEndpoints, apiEndpointId } from "@/lib/docs/api-endpoints-data";

export default function ApiEndpointsSection() {
  const endpoints = apiDocEndpoints(new Date());
  return (
  <>
        {endpoints.map((ep) => (
          <DocBodySection
            key={apiEndpointId(ep)}
            id={apiEndpointId(ep)}
            className="space-y-3 border-t border-hair pt-6 text-[0.84375rem] first:border-t-brand-deep"
            title={
              <span className="break-all font-[family-name:var(--font-display)] font-semibold text-brand-deep">
                <span className="marker marker-plan mr-2 align-middle">{ep.method}</span>
                <span className="sr-only"> </span>
                {ep.path}
                {ep.deprecatedScore ? (
                  <span className="marker marker-plan ml-2 align-middle text-[0.6875rem] font-medium uppercase tracking-wide">
                    deprecated
                  </span>
                ) : null}
              </span>
            }
          >
            <p className="text-brand">{ep.note}</p>

            {ep.request && (
              <div>
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-brand-lift">Request body</p>
                <CodeBlock code={ep.request} label={`Request body for ${ep.method} ${ep.path}`} />
              </div>
            )}

            <div>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-brand-lift">
                {ep.responseHeading ?? "Response"}
              </p>
              {ep.responseNote ? <p className="mb-2 text-brand">{ep.responseNote}</p> : null}
              <CodeBlock code={ep.response} label={`Response for ${ep.method} ${ep.path}`} />
            </div>
          </DocBodySection>
        ))}
  </>
  );
}