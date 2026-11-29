# @vet402/sdk observability (OpenTelemetry)

vet402 can attach judgment fields to the **active OpenTelemetry span** on the
SDK decision paths (`getDecision`, `payOrRefuse`, `SpendGuard.evaluate`) when
`@opentelemetry/api` is present. If the API package is not installed, the SDK
does not throw and behavior is unchanged.

## Span attributes

| Attribute | Meaning |
|---|---|
| `vet402.verdict` | Recommendation or local outcome (`ALLOW`, `WARN`, `BLOCK`, `DENY`, `unavailable`, …) |
| `vet402.host` | Seller host derived from the resource URL (no path or query) |
| `vet402.reason_code` | Primary reason code only (no payment bodies or signatures) |
| `vet402.formula_version` | Present when the decision body includes `rules_version` |
| `vet402.latency_ms` | Round-trip time for the judgment step, in milliseconds |

These names are stable for Langfuse, LangSmith, and other OTLP backends that
ingest standard span attributes.

## Optional peer dependency

```bash
npm install @opentelemetry/api
```

Ensure your process already registers a tracer provider (for example via your
framework or an SDK auto-instrumentation package). vet402 only **writes
attributes**. It does not start exporters.

## Zero-code fetch guard

To run a read-only `resolve` + `/decision` check before each outgoing
`fetch` (record only, payment code unchanged):

```bash
export VET402_GUARD=true
export VET402_API_URL=https://vet402.com/api/v1   # optional
node --import @vet402/sdk/register your-app.mjs
```

The package is ESM-only, so use `--import`, not `-r`. Importing the main entry
also installs the guard when the variable is set:

```js
import "@vet402/sdk"; // first line of your app, with VET402_GUARD=true in the environment
```

What the guard sends and skips:

- Each guarded `fetch` adds two read-only GET requests to the vet402 API before
  your request runs. Nothing is signed or paid.
- The URL sent to vet402 has no `user:password`, no fragment, and no
  credential-like query names (`key`, `api_key`, `token`, `sig`, `signature`,
  `access_token`, `secret`, and similar).
- Requests to the vet402 API itself, to loopback and private-range hosts
  (`localhost`, `127.0.0.1`, `10.x`, `192.168.x`, `*.internal`, and similar),
  and non-HTTP URLs are not checked and never blocked. An OTLP collector on
  `localhost` keeps working.

- A URL vet402 has no listing for (an LLM API, a trace exporter, any call that
  is not an x402 resource) is recorded as `unlisted` and never blocked. vet402
  lists only `https` URLs of at most 2048 characters, so `http://` and longer
  URLs read as `unlisted` without a request to vet402.
- The first 11 dropped query names are the ones the server already ignores
  when it builds a resource id. The others are dropped for privacy only, so a
  listing whose URL needs one of them reads as `unlisted`.

By default the guard **records** on the active span and does **not** block the
request. To stop before the downstream `fetch` when a listed resource's payer
decision is not a clean `ALLOW`, or the check could not be read (vet402
unreachable, `429`, `5xx`, degraded):

```bash
export VET402_GUARD_MODE=block
```

Blocked calls throw `Vet402GuardBlockedError` with `verdict`, `host`, and
`reasonCode`. An `http://` URL is checked as its `https://` form, so calling
a listed resource over plain http does not skip the check. A response that came
through a redirect is checked again at the URL it landed on, and in block mode a
non-`ALLOW` landing throws before the caller reads the answer. Any other value of
`VET402_GUARD_MODE` records only. With
`VET402_GUARD` unset, the SDK does not wrap `globalThis.fetch`.
