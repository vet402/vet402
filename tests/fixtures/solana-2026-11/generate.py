#!/usr/bin/env python3
"""Rebuild tests/fixtures/solana-2026-11 from the frozen 2026-11 CSV.

The unit test does not run this. It reads the files already written here.

  python3 tests/fixtures/solana-2026-11/generate.py --csv <freeze.csv> --json <freeze.json>
  python3 tests/fixtures/solana-2026-11/generate.py

With no arguments, this downloads the frozen month JSON and CSV from
https://vet402.com. It does not download delivery.csv or export.csv.

Keep rows whose status is settled and whose network starts with "solana".
Keep every column, in the frozen file's order, with no header row.
month_not_established for this month is computed from those rows (the freeze
already has a delivery column). The 366-day files are headers only, so the
script's truncated check still runs. Running totals are not reproduced.
"""
import argparse, csv, hashlib, importlib.util, io, json, subprocess, sys, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = Path(__file__).resolve().parent
MONTH = "2026-11"
BASE = "https://vet402.com"
UA = "report-recount/1.0.0 (+https://github.com/vet402/vet402)"
REPORT = ROOT / "content/reports/solana-2026-11.json"
LIMIT = 300 * 1024

EXPORT_HEADER = (
    "attempted_at,resource_key,network,status,amount_units,spent_units,tx_hash,"
    "http_status_paid,latency_ms,l2_schema,held_reason,request_body,request_body_sha256,"
    "settlement_source,request_query,request_query_sha256,confirmed_units,purchase_id,"
    "l2_reading,response_sha256,response_bytes\n"
)
DELIVERY_HEADER = (
    "purchase_id,attempted_at,latency_ms,observed_at,resource_key,network,delivery,"
    "delivery_reason,http_status_paid,body_bytes,payload_non_empty,held_reason,tx_hash,buyer,payer\n"
)


def load_reproduce():
    path = ROOT / "scripts/reports/reproduce-solana-month.py"
    spec = importlib.util.spec_from_file_location("reproduce_solana_month", path)
    if spec is None or spec.loader is None:
        sys.exit(f"cannot load {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=180) as r:
        return r.read()


def write_bytes(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", help="frozen month CSV body (no header), instead of downloading it")
    ap.add_argument("--json", help="frozen month JSON, instead of downloading it")
    a = ap.parse_args()
    if bool(a.csv) != bool(a.json):
        sys.exit("pass both --csv and --json, or neither")

    mod = load_reproduce()
    report = json.loads(REPORT.read_text(encoding="utf-8"))
    want_sha = report["source"]["contentSha256"]
    want_ne = report["monthNotEstablished"]

    json_url = f"{BASE}/api/v1/reports/{MONTH}.json"
    csv_url = f"{BASE}/api/v1/reports/{MONTH}.csv"
    if a.csv:
        meta_raw = Path(a.json).read_bytes()
        body = Path(a.csv).read_bytes()
    else:
        meta_raw = fetch(json_url)
        body = fetch(csv_url)

    full_sha = hashlib.sha256(body).hexdigest()
    meta = json.loads(meta_raw)
    if full_sha != want_sha or full_sha != meta.get("contentSha256"):
        sys.exit(f"frozen CSV sha {full_sha} does not match the published report {want_sha}")
    if meta.get("rowCount") != report["source"]["rowCount"]:
        sys.exit(f"rowCount {meta.get('rowCount')} != report {report['source']['rowCount']}")
    cols = list(meta["columns"])
    if "delivery" not in cols or "delivery_reason" not in cols:
        sys.exit("this generator expects a freeze that already has delivery columns")

    rows = list(csv.DictReader(io.StringIO(body.decode("utf-8")), fieldnames=cols))
    if len(rows) != meta["rowCount"]:
        sys.exit(f"parsed {len(rows)} rows, rowCount is {meta['rowCount']}")
    kept = [r for r in rows if r["status"] == "settled" and str(r["network"]).startswith("solana")]

    fig = mod.figures(kept, lambda r: r["delivery"])
    ne = mod.not_established_detail(kept, lambda r: r["delivery"], mod.delivery_reason_of, fig)
    if ne != want_ne:
        sys.exit(f"filtered rows emit {ne}, report has {want_ne}")

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    for r in kept:
        writer.writerow([r[c] for c in cols])
    text = buf.getvalue()
    again = list(csv.DictReader(io.StringIO(text), fieldnames=cols))
    if len(again) != len(kept):
        sys.exit("rewritten CSV parsed a different row count")
    for i, (src, dst) in enumerate(zip(kept, again)):
        for c in cols:
            if (src[c] or "") != (dst[c] or ""):
                sys.exit(f"row {i} column {c} changed when rewritten")
    slim = text.encode("utf-8")
    if len(slim) > LIMIT:
        sys.exit(f"filtered CSV is {len(slim)} bytes, over {LIMIT}")
    slim_sha = hashlib.sha256(slim).hexdigest()

    fixture_meta = dict(meta)
    fixture_meta["rowCount"] = len(kept)
    fixture_meta["contentSha256"] = slim_sha
    csv_path = Path(mod.local_body_path(OUT, csv_url))
    json_path = Path(mod.local_body_path(OUT, json_url))
    write_bytes(csv_path, slim)
    write_bytes(json_path, (json.dumps(fixture_meta, indent=2) + "\n").encode("utf-8"))
    write_bytes(Path(str(csv_path) + ".headers"), (json.dumps({"x-vet402-content-sha256": slim_sha}) + "\n").encode("utf-8"))

    for url, header in (
        (f"{BASE}/api/v1/observatory/delivery.csv?days=366", DELIVERY_HEADER),
        (f"{BASE}/api/v1/observatory/export.csv?days=366", EXPORT_HEADER),
    ):
        path = Path(mod.local_body_path(OUT, url))
        write_bytes(path, header.encode("utf-8"))
        write_bytes(Path(str(path) + ".headers"), (json.dumps({"x-vet402-truncated": "false"}) + "\n").encode("utf-8"))

    note = {
        "month": MONTH,
        "fullCsvSha256": full_sha,
        "fullRowCount": meta["rowCount"],
        "keptRowCount": len(kept),
        "keep": "status == settled and network starts with solana",
        "columns": "every frozen column, same order, no header row",
        "filteredCsvBytes": len(slim),
    }
    (OUT / "source.json").write_text(json.dumps(note, indent=2) + "\n", encoding="utf-8")

    ran = subprocess.run(
        [sys.executable, str(ROOT / "scripts/reports/reproduce-solana-month.py"), MONTH, "--from-dir", str(OUT)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if ran.returncode != 0:
        sys.exit(ran.stderr or ran.stdout)
    line = next((ln for ln in ran.stdout.splitlines() if ln.startswith("month_not_established ")), None)
    if line is None:
        sys.exit("script printed no month_not_established line")
    emitted = json.loads(line[len("month_not_established ") :])
    if emitted != want_ne:
        sys.exit(f"script emitted {emitted}, report has {want_ne}")
    print(f"wrote {len(kept)} rows, {len(slim)} bytes, month_not_established matches")


if __name__ == "__main__":
    main()
