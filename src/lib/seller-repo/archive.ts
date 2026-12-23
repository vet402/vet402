// ============================================================
// tar.gz を流しながら読む。ディスクに書かない・実行しない。
// 入口: readTarGz。
//
// 関門: 受け取る大きさ・展開後の大きさ・項目の数・時刻の上限（ArchiveStop）、道の飛び出し（.. と絶対の道）、
// シンボリックリンクとハードリンクの無視。1 ファイルの大きさは want が size を見て決める。
// ============================================================
import { takeTurn } from "./turns";
import { Readable, pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

export type ArchiveLimits = { maxDownloadBytes: number; maxUnpackedBytes: number; maxEntries: number };
export type ArchiveStopReason = "download_size_limit" | "unpacked_size_limit" | "entry_count_limit" | "time_limit";

export class ArchiveStop extends Error {
  constructor(readonly reason: ArchiveStopReason) {
    super(reason);
    this.name = "ArchiveStop";
  }
}

export class ArchiveUnreadable extends Error {
  constructor(why: string) {
    super(`archive_unreadable: ${why}`);
    this.name = "ArchiveUnreadable";
  }
}

export type ArchiveVisitor = {
  /** One regular file. Return true to receive its bytes. path is relative to the repository root. */
  want(path: string, size: number): boolean;
  /** Files come one at a time. The next one waits until this one is done. */
  file(path: string, bytes: Buffer): Promise<void>;
  /** A link or an entry whose path leaves the repository. Its content is not read. path is null when it is unsafe. */
  ignored(reason: "symlink" | "unsafe_path", path: string | null): void;
};

const BLOCK = 512;
const MAX_META_BYTES = 64 * 1024;

export type ArchiveInfo = { commit: string | null };

export async function readTarGz(
  body: AsyncIterable<Uint8Array>,
  limits: ArchiveLimits,
  visitor: ArchiveVisitor,
  expired: () => boolean,
): Promise<ArchiveInfo> {
  let downloaded = 0;
  async function* counted() {
    for await (const chunk of body) {
      downloaded += chunk.byteLength;
      if (downloaded > limits.maxDownloadBytes) throw new ArchiveStop("download_size_limit");
      if (expired()) throw new ArchiveStop("time_limit");
      yield chunk;
    }
  }
  const ready: ReadyFile[] = [];
  const tar = new TarReader(limits, visitor, ready);
  const handOver = async () => {
    for (const f of ready.splice(0)) await visitor.file(f.path, f.bytes);
  };
  const gunzip = createGunzip({ chunkSize: 256 * 1024 });
  const source = Readable.from(counted());
  pipeline(source, gunzip, () => undefined);
  try {
    for await (const chunk of gunzip) {
      if (expired()) throw new ArchiveStop("time_limit");
      await takeTurn();
      try {
        tar.push(chunk as Buffer);
      } finally {
        // Files that were complete before a limit was reached still count.
        await handOver();
      }
    }
  } catch (error) {
    if (error instanceof ArchiveStop || error instanceof ArchiveUnreadable) throw error;
    if (expired()) throw new ArchiveStop("time_limit");
    throw new ArchiveUnreadable("stream");
  } finally {
    source.destroy();
    gunzip.destroy();
  }
  tar.end();
  return { commit: tar.commit };
}

type ReadyFile = { path: string; bytes: Buffer };
type Current = { kind: "file" | "meta" | "skip"; type: string; path: string; left: number; padding: number; chunks: Buffer[] | null };

class TarReader {
  commit: string | null = null;
  private header = Buffer.alloc(0);
  private current: Current | null = null;
  private unpacked = 0;
  private entries = 0;
  private nextPath: string | null = null;
  private zeroBlocks = 0;

  constructor(
    private readonly limits: ArchiveLimits,
    private readonly visitor: ArchiveVisitor,
    private readonly ready: ReadyFile[],
  ) {}

  push(chunk: Buffer): void {
    this.unpacked += chunk.length;
    if (this.unpacked > this.limits.maxUnpackedBytes) throw new ArchiveStop("unpacked_size_limit");
    let at = 0;
    while (at < chunk.length) {
      const cur = this.current;
      if (cur) {
        if (cur.left > 0) {
          const take = Math.min(cur.left, chunk.length - at);
          // Copied: a slice would keep the whole gunzip chunk alive.
          if (cur.chunks) cur.chunks.push(Buffer.from(chunk.subarray(at, at + take)));
          cur.left -= take;
          at += take;
        } else {
          const take = Math.min(cur.padding, chunk.length - at);
          cur.padding -= take;
          at += take;
        }
        if (cur.left === 0 && cur.padding === 0) this.finish(cur);
        continue;
      }
      const take = Math.min(BLOCK - this.header.length, chunk.length - at);
      this.header = Buffer.concat([this.header, chunk.subarray(at, at + take)]);
      at += take;
      if (this.header.length === BLOCK) {
        const h = this.header;
        this.header = Buffer.alloc(0);
        this.open(h);
      }
    }
  }

  end(): void {
    if (this.current !== null || this.header.length > 0 || this.zeroBlocks < 1) throw new ArchiveUnreadable("ended early");
  }

  private open(h: Buffer): void {
    if (h.every((b) => b === 0)) {
      this.zeroBlocks++;
      return;
    }
    if (this.zeroBlocks > 0) throw new ArchiveUnreadable("data after the end");
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== octal(h, 148, 8)) throw new ArchiveUnreadable("checksum");
    if (++this.entries > this.limits.maxEntries) throw new ArchiveStop("entry_count_limit");
    const size = octal(h, 124, 12);
    const type = String.fromCharCode(h[156] || 48);
    const padding = (BLOCK - (size % BLOCK)) % BLOCK;
    let cur: Current;
    if (type === "x" || type === "g" || type === "L") {
      if (size > MAX_META_BYTES) throw new ArchiveUnreadable("metadata size");
      cur = { kind: "meta", type, path: "", left: size, padding, chunks: [] };
    } else {
      const prefix = h.toString("latin1", 257, 262) === "ustar" ? cstr(h, 345, 155) : "";
      const name = cstr(h, 0, 100);
      const full = this.nextPath ?? (prefix ? `${prefix}/${name}` : name);
      this.nextPath = null;
      cur = { kind: "skip", type, path: "", left: size, padding, chunks: null };
      if (type === "0" || type === "7") {
        const path = safePath(full);
        if (path === null) this.visitor.ignored("unsafe_path", null);
        else {
          cur.kind = "file";
          cur.path = path;
          if (this.visitor.want(path, size)) cur.chunks = [];
        }
      } else if (type === "1" || type === "2") this.visitor.ignored("symlink", safePath(full));
    }
    if (cur.left === 0 && cur.padding === 0) this.finish(cur);
    else this.current = cur;
  }

  private finish(cur: Current): void {
    this.current = null;
    if (!cur.chunks) return;
    const bytes = Buffer.concat(cur.chunks);
    if (cur.kind === "file") return void this.ready.push({ path: cur.path, bytes });
    if (cur.type === "L") {
      this.nextPath = bytes.toString("utf8").replace(/\0.*$/s, "");
      return;
    }
    const fields = pax(bytes);
    if (cur.type === "g") this.commit = fields.get("comment")?.match(/^[0-9a-f]{40}$/)?.[0] ?? this.commit;
    else this.nextPath = fields.get("path") ?? this.nextPath;
  }
}

function cstr(b: Buffer, at: number, length: number): string {
  const end = b.indexOf(0, at);
  return b.toString("utf8", at, end === -1 || end > at + length ? at + length : end);
}

function octal(b: Buffer, at: number, length: number): number {
  const text = b.toString("latin1", at, at + length).replace(/[\0 ]+$/, "").trim();
  if (!/^[0-7]{1,11}$/.test(text)) throw new ArchiveUnreadable("number");
  return parseInt(text, 8);
}

function pax(bytes: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(32, at);
    const size = space === -1 ? NaN : Number(bytes.toString("latin1", at, space));
    if (!Number.isInteger(size) || size <= space - at || at + size > bytes.length) throw new ArchiveUnreadable("pax");
    const record = bytes.toString("utf8", space + 1, at + size - 1);
    const eq = record.indexOf("=");
    if (eq > 0) out.set(record.slice(0, eq), record.slice(eq + 1));
    at += size;
  }
  return out;
}

/** Drops the top folder GitHub adds. null when the path is absolute, climbs out or holds control characters. */
export function safePath(full: string): string | null {
  if (full.startsWith("/") || full.length > 1024 || /[\u0000-\u001f\u007f\\]/.test(full)) return null;
  const parts = full.split("/");
  if (parts.length < 2 || parts.some((p) => p === "" || p === "." || p === "..")) return null;
  return parts.slice(1).join("/");
}
