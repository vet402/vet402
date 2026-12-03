#!/usr/bin/env python3
"""Recount the Solana monthly delivery report from vet402's public CSV files.

Read only. No key. Python 3 standard library only.

Usage:
  python3 reproduce-solana-month.py 2026-11            # frozen month (on or after the freeze)
  python3 reproduce-solana-month.py 2026-11 --live     # before the freeze: cut the live export to the UTC window
  python3 reproduce-solana-month.py 2026-11 --emit content/reports/solana-2026-11.json --status final
  python3 reproduce-solana-month.py 2026-11 --from-dir tests/fixtures/solana-2026-11

--from-dir reads each URL from a file in that directory. The file is the URL path.
A query string is appended as __q_<query> (delivery.csv?days=366 becomes
delivery.csv__q_days=366). Response headers the checks need are a JSON object in
the sibling <file>.headers. With no --from-dir, the script still reads https://vet402.com.

Frozen month:
  1. GET /api/v1/reports/<M>.json and /api/v1/reports/<M>.csv (no header row).
  2. The SHA-256 of the CSV body must equal contentSha256 in the JSON and the
     x-vet402-content-sha256 header. Otherwise the script exits 1.
  3. Delivery comes from the frozen delivery column when the month has one,
     else from delivery.csv?days=366 joined on purchase_id.
Running totals always come from export.csv?days=366 and delivery.csv?days=366
at the time of the run.

Definitions (same as the report page):
  Settled              status = settled and network starts with "solana"
  Delivered            settled rows whose delivery is "delivered"
  HTTP 4xx after payment   settled rows whose http_status_paid starts with 4, not delivered
  No HTTP response     settled rows with an empty http_status_paid
  Other outcomes       the remaining settled rows
  monthNotEstablished  not_established rows split by delivery_reason (settled_4xx, no_http_status),
                       plus settled excluding inconclusive 4xx (settled minus settled_4xx)
  Endpoints            distinct resource_key values
  Solana rows SHA-256  the Solana rows of the source, in source order, written with
                       csv.writer(lineterminator="\\n") over the source columns

The output names no seller: no host, address or transaction is printed.
"""
import argparse, csv, hashlib, io, json, os, sys, urllib.error, urllib.parse, urllib.request

BASE = "https://vet402.com"
UA = "report-recount/1.0.0 (+https://github.com/vet402/vet402)"
FROM_DIR = None
csv.field_size_limit(1 << 30)


def local_body_path(root, url):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.netloc != "vet402.com":
        sys.exit(f"no local file mapped for {url}")
    if parts.query and ("/" in parts.query or ".." in parts.query or "\x00" in parts.query):
        sys.exit(f"refusing query for {url}")
    rel = parts.path.lstrip("/")
    if parts.query:
        rel += "__q_" + parts.query
    root_real = os.path.realpath(root)
    full = os.path.realpath(os.path.join(root_real, rel))
    if full != root_real and not full.startswith(root_real + os.sep):
        sys.exit(f"refusing path for {url}")
    return full


def read_local(root, url):
    path = local_body_path(root, url)
    if not os.path.isfile(path):
        sys.exit(f"missing local body for {url}\n{path}")
    with open(path, "rb") as f:
        body = f.read()
    headers = {}
    header_path = path + ".headers"
    if os.path.isfile(header_path):
        with open(header_path, encoding="utf-8") as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            sys.exit(f"headers file is not an object: {header_path}")
        headers = {str(k).lower(): "" if v is None else str(v) for k, v in raw.items()}
    return body, headers


def get(url):
    if FROM_DIR is not None:
        return read_local(FROM_DIR, url)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=180) as r:
        return r.read(), {k.lower(): v for k, v in r.headers.items()}


def month_window(month):
    y, m = (int(x) for x in month.split("-"))
    ny, nm = (y + 1, 1) if m == 12 else (y, m + 1)
    return f"{y:04d}-{m:02d}-01T00:00:00Z", f"{ny:04d}-{nm:02d}-01T00:00:00Z"


def read_delivery():
    body, h = get(f"{BASE}/api/v1/observatory/delivery.csv?days=366")
    if h.get("x-vet402-truncated") != "false":
        sys.exit("delivery.csv is truncated. Stop.")
    rows = {r["purchase_id"]: r["delivery"] for r in csv.DictReader(io.StringIO(body.decode("utf-8")))}
    return rows, h.get("x-vet402-retrieved-at")


def read_live_export():
    body, h = get(f"{BASE}/api/v1/observatory/export.csv?days=366")
    if h.get("x-vet402-truncated") != "false":
        sys.exit("export.csv is truncated. Stop.")
    reader = csv.DictReader(io.StringIO(body.decode("utf-8")))
    rows = list(reader)
    return rows, list(reader.fieldnames or []), h.get("x-vet402-retrieved-at")


def figures(rows, delivery_of):
    s = [r for r in rows if r["status"] == "settled" and r["network"].startswith("solana")]
    dl = [r for r in s if delivery_of(r) == "delivered"]
    rest = [r for r in s if delivery_of(r) != "delivered"]
    h4 = [r for r in rest if r["http_status_paid"].startswith("4")]
    nr = [r for r in rest if not r["http_status_paid"]]
    return {
        "settled": len(s),
        "delivered": len(dl),
        "http4xxAfterPayment": len(h4),
        "noHttpResponse": len(nr),
        "other": len(rest) - len(h4) - len(nr),
        "endpointsSettled": len({r["resource_key"] for r in s}),
        "endpointsDelivered": len({r["resource_key"] for r in dl}),
    }


def not_established_detail(rows, delivery_of, reason_of, month_fig):
    s = [r for r in rows if r["status"] == "settled" and r["network"].startswith("solana")]
    ne = [r for r in s if delivery_of(r) == "not_established"]
    s4 = sum(1 for r in ne if reason_of(r) == "settled_4xx")
    nhs = sum(1 for r in ne if reason_of(r) == "no_http_status")
    return {
        "notEstablished": len(ne),
        "settled4xx": s4,
        "noHttpStatus": nhs,
        "settledExcludingInconclusive4xx": month_fig["settled"] - s4,
    }


def delivery_reason_of(row):
    if row.get("delivery_reason"):
        return row["delivery_reason"]
    if row["http_status_paid"].startswith("4"):
        return "settled_4xx"
    if not row["http_status_paid"]:
        return "no_http_status"
    return "other"


def solana_rows_sha256(rows, cols):
    b = io.StringIO()
    w = csv.writer(b, lineterminator="\n")
    for r in rows:
        if r["network"].startswith("solana"):
            w.writerow([r[c] for c in cols])
    return hashlib.sha256(b.getvalue().encode("utf-8")).hexdigest()


def main():
    global FROM_DIR
    ap = argparse.ArgumentParser()
    ap.add_argument("month")
    ap.add_argument("--live", action="store_true", help="before the freeze: use the live export")
    ap.add_argument("--emit", help="write the report data file (JSON) to this path")
    ap.add_argument("--status", choices=["draft", "final"], default="draft")
    ap.add_argument("--published", help="YYYY-MM-DD, written to the data file with --status final")
    ap.add_argument("--from-dir", help="read each URL from a file in this directory instead of the network")
    a = ap.parse_args()
    FROM_DIR = a.from_dir
    start, end = month_window(a.month)
    delivery, delivery_at = read_delivery()
    live_rows, live_cols, live_at = read_live_export()

    if a.live:
        month_rows = [r for r in live_rows if start[:16] <= r["attempted_at"] < end[:16]]
        month_cols = live_cols
        month_delivery = lambda r: delivery.get(r["purchase_id"])
        source = {
            "kind": "live_export",
            "csvUrl": f"{BASE}/api/v1/observatory/export.csv?days=366",
            "retrievedAt": live_at,
            "deliveryCsvUrl": f"{BASE}/api/v1/observatory/delivery.csv?days=366",
            "deliveryRetrievedAt": delivery_at,
            "frozenAt": None,
            "rowCount": None,
            "contentSha256": None,
        }
    else:
        try:
            meta_raw, _ = get(f"{BASE}/api/v1/reports/{a.month}.json")
        except urllib.error.HTTPError as e:
            sys.exit(f"{a.month} is not frozen yet (HTTP {e.code}). Run again after the freeze, or pass --live.")
        meta = json.loads(meta_raw)
        body, h = get(f"{BASE}/api/v1/reports/{a.month}.csv")
        sha = hashlib.sha256(body).hexdigest()
        ok = sha == meta.get("contentSha256") == h.get("x-vet402-content-sha256")
        print(f"frozen {a.month} frozenAt {meta.get('frozenAt')} rowCount {meta.get('rowCount')}")
        print(f"sha256 body {sha} json {meta.get('contentSha256')} header {h.get('x-vet402-content-sha256')} -> {'MATCH' if ok else 'MISMATCH'}")
        if not ok:
            sys.exit(1)
        month_cols = list(meta["columns"])
        month_rows = list(csv.DictReader(io.StringIO(body.decode("utf-8")), fieldnames=month_cols))
        if len(month_rows) != meta.get("rowCount"):
            sys.exit(f"row count {len(month_rows)} != rowCount {meta.get('rowCount')}")
        if "delivery" in month_cols:
            month_delivery = lambda r: r["delivery"]
            delivery_src = None
        else:
            month_delivery = lambda r: delivery.get(r["purchase_id"])
            delivery_src = f"{BASE}/api/v1/observatory/delivery.csv?days=366"
        source = {
            "kind": "frozen",
            "csvUrl": f"{BASE}/api/v1/reports/{a.month}.csv",
            "retrievedAt": meta.get("frozenAt"),
            "deliveryCsvUrl": delivery_src,
            "deliveryRetrievedAt": delivery_at if delivery_src else None,
            "frozenAt": meta.get("frozenAt"),
            "rowCount": meta.get("rowCount"),
            "contentSha256": sha,
        }

    source["solanaRowsSha256"] = solana_rows_sha256(month_rows, month_cols)
    month_fig = figures(month_rows, month_delivery)
    month_ne = not_established_detail(month_rows, month_delivery, delivery_reason_of, month_fig)
    total_fig = figures(live_rows, lambda r: delivery.get(r["purchase_id"]))
    networks = sorted({r["network"] for r in month_rows if r["network"].startswith("solana")})
    print(f"networks {networks}")
    print("month " + json.dumps(month_fig))
    print("month_not_established " + json.dumps(month_ne))
    print("running_totals asOf " + str(live_at) + " " + json.dumps(total_fig))
    print(f"solana rows sha256 {source['solanaRowsSha256']}")

    if a.emit:
        data = {
            "v": 1,
            "status": a.status,
            "chain": "Solana",
            "network": networks[0] if len(networks) == 1 else "solana",
            "month": a.month,
            "periodStart": start,
            "periodEndExclusive": end,
            "published": a.published if a.status == "final" else None,
            "source": source,
            "monthFigures": month_fig,
            "monthNotEstablished": month_ne,
            "runningTotals": {"asOf": live_at, **total_fig},
        }
        with open(a.emit, "w", encoding="utf-8") as f:
            f.write(json.dumps(data, indent=2) + "\n")
        print(f"wrote {a.emit}")


if __name__ == "__main__":
    main()
