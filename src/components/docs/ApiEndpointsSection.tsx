import DocBodySection from "@/components/docs/DocBodySection";
import ApiEndpointExamplePanel from "@/components/docs/ApiEndpointExamplePanel";
import TableScroll from "@/components/site/TableScroll";
import { API_DOC_ENDPOINTS, apiEndpointId } from "@/lib/docs/api-endpoints-data";
import { endpointHasExamples } from "@/lib/docs/api-endpoint-examples";
import { openApiParametersFor } from "@/lib/docs/api-endpoint-openapi-params";

export default function ApiEndpointsSection() {
  return (
    <>
      {API_DOC_ENDPOINTS.map((ep) => {
        const hasExamples = endpointHasExamples(ep);
        const parameters = openApiParametersFor(ep);

        return (
          <DocBodySection
            key={apiEndpointId(ep)}
            id={apiEndpointId(ep)}
            className="border-t border-hair pt-6 text-[0.84375rem] first:border-t-brand-deep"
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
            <div
              className={
                hasExamples
                  ? "space-y-3 lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-10 lg:gap-y-3"
                  : "space-y-3"
              }
            >
              <div className="min-w-0 space-y-3">
                <p className="text-brand">{ep.note}</p>

                {parameters.length > 0 ? (
                  <div>
                    <p className="mb-1 text-xs font-medium uppercase tracking-wide text-brand-lift">
                      Parameters
                    </p>
                    <TableScroll label={`Parameters for ${ep.method} ${ep.path}`}>
                      <table className="fact-table w-full text-left">
                        <thead>
                          <tr>
                            <th scope="col">Name</th>
                            <th scope="col">In</th>
                            <th scope="col">Type</th>
                            <th scope="col">Required</th>
                          </tr>
                        </thead>
                        <tbody>
                          {parameters.map((p) => (
                            <tr key={`${p.in}-${p.name}`}>
                              <td>
                                <code className="text-brand-deep">{p.name}</code>
                                {p.description ? (
                                  <p className="mt-0.5 text-brand-lift">{p.description}</p>
                                ) : null}
                              </td>
                              <td>{p.in}</td>
                              <td>{p.type}</td>
                              <td>{p.required ? "yes" : "no"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </TableScroll>
                  </div>
                ) : null}
              </div>

              {hasExamples ? (
                <div className="api-endpoint-examples-col min-w-0 space-y-3 lg:sticky lg:top-32">
                  <ApiEndpointExamplePanel ep={ep} />
                </div>
              ) : null}
            </div>
          </DocBodySection>
        );
      })}
    </>
  );
}