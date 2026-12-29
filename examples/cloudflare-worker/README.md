# vet402 check proxy (Cloudflare Worker)

A read-only Worker in front of vet402's keyless check API. Your app or agent calls the Worker, and the Worker forwards `GET /check` and `POST /check/presign` to vet402. It takes no API key and forwards no credentials from the caller. Without a key, the first 1,000 calls per IP each UTC day are free. Calls through one Worker share its outgoing IPs. `POST /check/presign` is not in that count.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/vet402/vet402/tree/main/examples/cloudflare-worker)

## Deploy by hand

```bash
cd examples/cloudflare-worker
npm ci
npx wrangler deploy
```

`VET402_ORIGIN` in `wrangler.toml` sets the vet402 origin. It must be `https`. The default is `https://vet402.com`.

## Requests

Check a seller URL (percent-encode the x402 URL):

```bash
curl -sS 'https://vet402-check-proxy.<your-subdomain>.workers.dev/check?url=https%3A%2F%2Fapi.example.com%2Fx402'
```

Scan a seller's 402 body before signing:

```bash
curl -sS -X POST 'https://vet402-check-proxy.<your-subdomain>.workers.dev/check/presign' \
  -H 'content-type: application/json' \
  -d @challenge.json
```

Any other path answers 404. Any other method answers 405 with an `Allow` header. `OPTIONS` answers the CORS preflight.

## Headers kept from vet402

| Header | Meaning |
| --- | --- |
| `Content-Type` | The JSON type of the vet402 answer. |
| `Cache-Control` | The cache rule vet402 sent. The Worker keeps a GET answer with status 200 only when this header allows a shared cache (`s-maxage` or `max-age`, and not `private` or `no-store`). `GET /api/v1/check` answers `private, no-store` today, so check answers are not kept. |
| `Vet402-Signature` | Ed25519 signature over the answer. See [docs/response-signatures.md](../../docs/response-signatures.md). |
| `Vet402-Signed-Path` | Added by the Worker. The vet402 path and query it fetched, such as `/api/v1/check?url=...`. The signature covers this path, not the Worker's `/check` path, so verify against this value. |
| `x-vet402-*` | Other vet402 headers. |
| `Retry-After` | Sent with a rate-limited answer. |
| `Server-Timing` | Timing from vet402 when present. |

The Worker adds `Access-Control-Allow-Origin: *` and lists the kept headers in `Access-Control-Expose-Headers` for browser code.

## Limits

- vet402 counts its per-IP limit against the Worker's outgoing IP, not against each of your users. If many users share one Worker, add your own limit in the Worker.
- `POST /check/presign` accepts `application/json` only, up to 64 KiB.
- `url` must be one absolute `http` or `https` URL of at most 2048 characters. Other query parameters are not forwarded.

## Tests

```bash
npm ci
npm test
npm run typecheck
```

The tests run offline with a fake fetch and a fake cache.
