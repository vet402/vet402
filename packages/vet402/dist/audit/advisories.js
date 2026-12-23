export const OSV_QUERY_URL = "https://api.osv.dev/v1/query";
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_PAGES = 3;
export async function compareWithAdvisories(packages, opts = {}) {
    const doFetch = opts.fetch ?? fetch;
    const signal = AbortSignal.timeout(opts.timeoutMs ?? 6_000);
    const max = opts.maxPackages ?? 24;
    const out = packages.map((p) => ({ ...p, status: "unread", advisories: [] }));
    let next = 0;
    const worker = async () => {
        while (next < Math.min(max, out.length)) {
            const row = out[next++];
            try {
                row.advisories = await readAdvisories(row, doFetch, signal);
                row.status = row.advisories.length > 0 ? "advisory_found" : "none_published";
            }
            catch {
                row.advisories = [];
                row.status = "unread";
            }
        }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return out;
}
async function readAdvisories(pkg, doFetch, signal) {
    const found = [];
    let pageToken;
    for (let page = 0; page < MAX_PAGES; page++) {
        const res = await doFetch(OSV_QUERY_URL, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({
                package: { name: pkg.name, ecosystem: pkg.ecosystem },
                version: pkg.version,
                ...(pageToken ? { page_token: pageToken } : {}),
            }),
            redirect: "error",
            cache: "no-store",
            signal,
        });
        if (res.status !== 200)
            throw new Error(`osv_http_${res.status}`);
        const body = JSON.parse(await readCapped(res));
        // {} is how OSV says it has nothing. Any other field without vulns, such as an error object, is no answer.
        if (!isRecord(body) || (body.vulns !== undefined && !Array.isArray(body.vulns)))
            throw new Error("osv_shape");
        if (body.vulns === undefined && Object.keys(body).some((k) => k !== "next_page_token"))
            throw new Error("osv_shape");
        for (const v of body.vulns ?? []) {
            if (!isRecord(v) || typeof v.id !== "string" || !/^[A-Za-z0-9._:-]{3,80}$/.test(v.id))
                throw new Error("osv_shape");
            if (typeof v.withdrawn === "string")
                continue;
            found.push(toAdvisory(v, pkg));
        }
        if (typeof body.next_page_token !== "string" || body.next_page_token === "")
            return found;
        pageToken = body.next_page_token;
    }
    throw new Error("osv_too_many_pages");
}
async function readCapped(res) {
    if (!res.body)
        return res.text();
    const chunks = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done)
            break;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new Error("osv_too_large");
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
}
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function toAdvisory(v, pkg) {
    const db = isRecord(v.database_specific) ? v.database_specific : {};
    const severity = typeof db.severity === "string" && /^[A-Za-z]{2,12}$/.test(db.severity) ? db.severity.toUpperCase() : null;
    return {
        id: v.id,
        aliases: (Array.isArray(v.aliases) ? v.aliases : []).filter((a) => typeof a === "string" && /^[A-Za-z0-9._:-]{3,80}$/.test(a)).slice(0, 5),
        url: v.id.startsWith("GHSA-") ? `https://github.com/advisories/${v.id}` : `https://osv.dev/vulnerability/${v.id}`,
        severity,
        summary: typeof v.summary === "string" ? v.summary.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, 160) || null : null,
        fixedIn: fixedVersions(v.affected, pkg),
    };
}
/** The fix of the range that holds this version. When no range can be matched, every fix the advisory names for the package. */
function fixedVersions(affected, pkg) {
    const inRange = new Set();
    const all = new Set();
    let matched = false;
    for (const a of Array.isArray(affected) ? affected : []) {
        if (!isRecord(a) || !isRecord(a.package) || a.package.ecosystem !== pkg.ecosystem || a.package.name !== pkg.name)
            continue;
        for (const r of Array.isArray(a.ranges) ? a.ranges : []) {
            if (!isRecord(r) || r.type === "GIT" || !Array.isArray(r.events))
                continue;
            let introduced = null;
            for (const e of r.events) {
                if (!isRecord(e))
                    continue;
                if (typeof e.introduced === "string")
                    introduced = e.introduced;
                const end = typeof e.fixed === "string" ? e.fixed : null;
                if (end !== null)
                    all.add(end);
                if (introduced === null)
                    continue;
                const from = introduced === "0" ? 1 : compareVersions(pkg.version, introduced, pkg.ecosystem);
                if (end !== null) {
                    const to = compareVersions(pkg.version, end, pkg.ecosystem);
                    if (from !== null && to !== null && from >= 0 && to < 0) {
                        matched = true;
                        inRange.add(end);
                    }
                    introduced = null;
                }
                else if (typeof e.last_affected === "string") {
                    const to = compareVersions(pkg.version, e.last_affected, pkg.ecosystem);
                    if (from !== null && to !== null && from >= 0 && to <= 0)
                        matched = true;
                    introduced = null;
                }
            }
            // A range left open has no fix yet.
            if (introduced !== null) {
                const from = introduced === "0" ? 1 : compareVersions(pkg.version, introduced, pkg.ecosystem);
                if (from !== null && from >= 0)
                    matched = true;
            }
        }
    }
    const safe = (s) => /^[0-9A-Za-z.+!_-]{1,60}$/.test(s);
    return [...(matched ? inRange : all)].filter(safe).slice(0, 5);
}
function parseVersion(v, ecosystem) {
    if (ecosystem === "npm") {
        const m = v.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
        if (!m)
            return null;
        return { release: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split(".").map((p) => (/^\d+$/.test(p) ? +p : p)) : null, post: 0 };
    }
    const m = v.toLowerCase().match(/^v?(\d+(?:\.\d+)*)(?:[-_.]?(dev|alpha|beta|a|b|c|rc|pre|preview|post)[-_.]?(\d*))?(?:\+.*)?$/);
    if (!m)
        return null;
    const order = { dev: 0, a: 1, alpha: 1, b: 2, beta: 2, c: 3, rc: 3, pre: 3, preview: 3 };
    const n = Number(m[3] || 0);
    const isPost = m[2] === "post";
    return { release: m[1].split(".").map(Number), pre: m[2] && !isPost ? [order[m[2]], n] : null, post: isPost ? n + 1 : 0 };
}
/** -1, 0 or 1, or null when either version has a form this file does not order. */
export function compareVersions(a, b, ecosystem) {
    const x = parseVersion(a, ecosystem);
    const y = parseVersion(b, ecosystem);
    if (!x || !y)
        return null;
    for (let i = 0; i < Math.max(x.release.length, y.release.length); i++) {
        const d = (x.release[i] ?? 0) - (y.release[i] ?? 0);
        if (d !== 0)
            return Math.sign(d);
    }
    if (x.pre && !y.pre)
        return -1;
    if (!x.pre && y.pre)
        return 1;
    if (x.pre && y.pre) {
        for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
            const p = x.pre[i];
            const q = y.pre[i];
            if (p === undefined)
                return -1;
            if (q === undefined)
                return 1;
            if (p === q)
                continue;
            if (typeof p === "number" && typeof q === "string")
                return -1;
            if (typeof p === "string" && typeof q === "number")
                return 1;
            return p < q ? -1 : 1;
        }
    }
    return Math.sign(x.post - y.post);
}
