import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { localDayWindow } from "../dist/scored-buyer/local-day.js";
import { observeFromArchive } from "../dist/scored-buyer/observe-archive.js";
import { stationPlace } from "../dist/scored-buyer/places.js";

const H = 3_600_000;
const KSEA = JSON.parse(readFileSync(new URL("./fixtures/nws-ksea-2026-12-31.json", import.meta.url), "utf8"));

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(".000Z", "Z");

const saveArchive = (dir, startMs, endMs, pages) => saveBody(dir, startMs, endMs, `${pages.map((p) => JSON.stringify(p)).join("\n")}\n`);

function saveBody(dir, startMs, endMs, body) {
  mkdirSync(dir, { recursive: true });
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const name = `${stamp(startMs)}_${stamp(endMs)}_${hash}.json.gz`;
  writeFileSync(join(dir, name), gzipSync(body));
  return join(dir, name);
}

async function withArchive(fn) {
  const root = mkdtempSync(join(tmpdir(), "scored-obs-"));
  try {
    return await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const station = "KSEA";
const date = "2026-12-31";
const win = localDayWindow(date, stationPlace(station).timeZone);
assert.ok(win);
const { start_ms: from_ms, end_ms: to_ms } = win;
const graceEnd = to_ms + 3 * H;

test("observe: picks the earliest-ending archive that covers the window", async () => {
  await withArchive(async (root) => {
    const dir = join(root, station);
    saveArchive(dir, from_ms - H, graceEnd + H, [KSEA]);
    saveArchive(dir, from_ms - 2 * H, graceEnd, [KSEA]);
    saveArchive(dir, from_ms, graceEnd + 2 * H, [KSEA]);
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + H });
    const a = await observe({ station, local_date: date, from_ms, to_ms });
    assert.equal(a.status, "scored");
  });
});

test("observe: ignores a later file that would mix corrected values", async () => {
  await withArchive(async (root) => {
    const dir = join(root, station);
    saveArchive(dir, from_ms, graceEnd, [KSEA]);
    const page2 = structuredClone(KSEA);
    page2.features[0].properties.temperature.value = 999;
    saveArchive(dir, from_ms, graceEnd + H, [page2]);
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + 2 * H });
    const a = await observe({ station, local_date: date, from_ms, to_ms });
    assert.equal(a.status, "scored");
    assert.notEqual(a.value_dc, 9990);
  });
});

test("observe: one second short of grace makes the archive unfit", async () => {
  await withArchive(async (root) => {
    const dir = join(root, station);
    saveArchive(dir, from_ms, graceEnd - 1000, [KSEA]);
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + H });
    const a = await observe({ station, local_date: date, from_ms, to_ms });
    assert.equal(a.status, "incomplete");
  });
});

test("observe: start one second late makes the archive unfit", async () => {
  await withArchive(async (root) => {
    const dir = join(root, station);
    saveArchive(dir, from_ms + 1000, graceEnd + H, [KSEA]);
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + 2 * H });
    const a = await observe({ station, local_date: date, from_ms, to_ms });
    assert.equal(a.status, "incomplete");
  });
});

test("observe: corrupt archives throw instead of trying another file", async () => {
  const cases = { hash: /archive_hash_mismatch/, gzip: /archive_gzip_invalid/, json: /archive_json_invalid/, obs: /archive_observations_invalid/, empty: /archive_empty/, folder: /archive_not_file/ };
  for (const [kind, error] of Object.entries(cases)) {
    await withArchive(async (root) => {
      const dir = join(root, station);
      saveArchive(dir, from_ms, graceEnd + H, [KSEA]);
      const chosen = saveArchive(dir, from_ms, graceEnd, [KSEA]);
      if (kind === "hash") {
        const text = readFileSync(chosen);
        writeFileSync(chosen, text);
        const wrong = chosen.replace(/_[0-9a-f]{16}\.json\.gz$/, "_0000000000000000.json.gz");
        renameSync(chosen, wrong);
      } else if (kind === "gzip") {
        writeFileSync(chosen, Buffer.from("not gzip"));
      } else {
        rmSync(chosen);
        if (kind === "folder") mkdirSync(chosen);
        else saveBody(dir, from_ms, graceEnd, { json: "not-json\n", obs: `${JSON.stringify({ features: [{}] })}\n`, empty: "" }[kind]);
      }
      const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + 2 * H });
      await assert.rejects(() => observe({ station, local_date: date, from_ms, to_ms }), error);
    });
  }
});

test("observe: bad station paths and symlinks are rejected", async () => {
  await withArchive(async (root) => {
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd });
    await assert.rejects(() => observe({ station: "KX/ORD", local_date: date, from_ms, to_ms }), /station_invalid/);
    await assert.rejects(() => observe({ station: "K..A", local_date: date, from_ms, to_ms }), /station_invalid/);
    const dir = join(root, station);
    const path = saveArchive(dir, from_ms, graceEnd + H, [KSEA]);
    const kept = `${path}.kept`;
    renameSync(path, kept);
    symlinkSync(kept, path);
    await assert.rejects(() => observe({ station, local_date: date, from_ms, to_ms }), /archive_symlink/);
  });
});

test("observe: zero archives yields incomplete", async () => {
  await withArchive(async (root) => {
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + H });
    const a = await observe({ station, local_date: date, from_ms, to_ms });
    assert.equal(a.status, "incomplete");
  });
});

test("observe: two json pages on one line fails", async () => {
  await withArchive(async (root) => {
    const dir = join(root, station);
    mkdirSync(dir, { recursive: true });
    const body = `${JSON.stringify(KSEA)}${JSON.stringify(KSEA)}\n`;
    const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
    writeFileSync(join(dir, `${stamp(from_ms)}_${stamp(graceEnd + H)}_${hash}.json.gz`), gzipSync(body));
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + 2 * H });
    await assert.rejects(() => observe({ station, local_date: date, from_ms, to_ms }), /archive_json_invalid/);
  });
});

test("observe: fall DST local day length is read through answerOf", async () => {
  const fall = "2027-11-07";
  const w = localDayWindow(fall, stationPlace(station).timeZone);
  assert.equal(w.end_ms - w.start_ms, 25 * H);
  await withArchive(async (root) => {
    saveArchive(join(root, station), w.start_ms, w.end_ms + 3 * H, [KSEA]);
    const observe = observeFromArchive({ folder: root, nowMs: () => w.end_ms + 4 * H });
    const a = await observe({ station, local_date: fall, from_ms: w.start_ms, to_ms: w.end_ms });
    assert.equal(a.status, "unscored");
    assert.equal(a.reason, "gap");
  });
});

test("observe: a folder that cannot be read and an oversized file are errors", async () => {
  await withArchive(async (root) => {
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + 2 * H });
    writeFileSync(join(root, station), "x");
    await assert.rejects(() => observe({ station, local_date: date, from_ms, to_ms }), /archive_folder_unreadable/);
    rmSync(join(root, station));
    saveArchive(join(root, station), from_ms, graceEnd, [KSEA, "a".repeat(20 * 1024 * 1024)]);
    await assert.rejects(() => observe({ station, local_date: date, from_ms, to_ms }), /archive_gzip_invalid/);
  });
});

test("observe: a file that ends too early does not hide a later one that covers the window", async () => {
  await withArchive(async (root) => {
    const dir = join(root, station);
    saveArchive(dir, from_ms, graceEnd - 1000, [KSEA]);
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + 10 * H });
    assert.notEqual((await observe({ station, local_date: date, from_ms, to_ms })).status, "scored");
    saveArchive(dir, from_ms, graceEnd + H, [KSEA]);
    const all = await observe({ station, local_date: date, from_ms, to_ms });
    const alone = await (await withArchive(async (other) => {
      saveArchive(join(other, station), from_ms, graceEnd + H, [KSEA]);
      return observeFromArchive({ folder: other, nowMs: () => graceEnd + 10 * H })({ station, local_date: date, from_ms, to_ms });
    }));
    assert.deepEqual(all, alone);
    assert.notEqual(all.status, "pending");
  });
});

test("observe: the folder is an absolute path, and of two files with one end the later start is used", async () => {
  assert.throws(() => observeFromArchive({ folder: "weather", nowMs: () => 0 }), /folder_not_absolute/);
  await withArchive(async (root) => {
    const dir = join(root, station);
    saveArchive(dir, from_ms, graceEnd, [KSEA]);
    saveArchive(dir, from_ms - H, graceEnd, [{ type: "another kind of page" }]);
    const observe = observeFromArchive({ folder: root, nowMs: () => graceEnd + H });
    assert.equal((await observe({ station, local_date: date, from_ms, to_ms })).status, "scored");
  });
});
