// check_github_repo の試験で使う偽の GitHub（ls-refs と tar.gz）。中身は要求どおりに組み立てる。
import { gzipSync } from "node:zlib";

export const SHA = "a".repeat(40);

export type TarEntry = { path: string; text?: string | Buffer; type?: string; link?: string; raw?: boolean };

function header(path: string, size: number, type: string, link = ""): Buffer {
  const h = Buffer.alloc(512);
  h.write(path, 0, 100, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(type, 156);
  h.write(link, 157, 100, "utf8");
  h.write("ustar\0" + "00", 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

function block(path: string, body: Buffer, type: string, link?: string): Buffer[] {
  return [header(path, body.length, type, link), body, Buffer.alloc((512 - (body.length % 512)) % 512)];
}

function paxRecord(key: string, value: string): Buffer {
  const rest = ` ${key}=${value}\n`;
  let size = Buffer.byteLength(rest) + 1;
  while (String(size).length + Buffer.byteLength(rest) !== size) size = String(size).length + Buffer.byteLength(rest);
  return Buffer.from(`${size}${rest}`);
}

/** raw: the path is written as is. Otherwise it goes below the top folder GitHub adds. */
export function tar(entries: TarEntry[], opts: { commit?: string; end?: boolean } = {}): Buffer {
  const out: Buffer[] = block("pax_global_header", paxRecord("comment", opts.commit ?? SHA), "g");
  for (const e of entries) {
    const path = e.raw ? e.path : `shop-${SHA.slice(0, 7)}/${e.path}`;
    const body = Buffer.isBuffer(e.text) ? e.text : Buffer.from(e.text ?? "");
    if (Buffer.byteLength(path) > 100) out.push(...block("pax", paxRecord("path", path), "x"));
    out.push(...block(path.slice(0, 100), body, e.type ?? "0", e.link));
  }
  if (opts.end !== false) out.push(Buffer.alloc(1024));
  return Buffer.concat(out);
}

export const tgz = (entries: TarEntry[], opts?: Parameters<typeof tar>[1]): Buffer => gzipSync(tar(entries, opts));

const pkt = (s: string) => (Buffer.byteLength(s) + 4).toString(16).padStart(4, "0") + s;

export type FakeGithub = {
  fetch: typeof fetch;
  calls: { url: string; init: RequestInit }[];
};

export function fakeGithub(input: {
  refs?: string[];
  /** Commits the default branch contains, for the one negotiation round of git fetch. */
  contained?: string[];
  archive?: Buffer | (() => Response | Promise<Response>);
  git?: (body: string) => Response;
  osv?: (body: { package: { name: string }; version: string }) => Response | Promise<Response>;
}): FakeGithub {
  const calls: FakeGithub["calls"] = [];
  const refs = input.refs ?? [`${SHA} HEAD symref-target:refs/heads/main`, `${SHA} refs/heads/main`];
  const doFetch = async (url: unknown, init: RequestInit = {}) => {
    const href = String(url);
    calls.push({ url: href, init });
    const { host } = new URL(href);
    if (host === "github.com") {
      if (input.git) return input.git(String(init.body));
      const have = String(init.body).match(/command=fetch\n[\s\S]*have ([0-9a-f]{40})\n0000$/)?.[1];
      if (have) {
        // GitHub sends ACK alone for a commit it stores for a fork, and ACK with ready when the wanted head contains it.
        const ready = input.contained?.includes(have) ? `${pkt("ready\n")}0001${pkt("packfile\n")}${"x".repeat(5000)}` : "0000";
        return new Response(pkt("acknowledgments\n") + pkt(`ACK ${have}\n`) + ready, { status: 200 });
      }
      const asked = [...String(init.body).matchAll(/ref-prefix (\S+)/g)].map((m) => m[1]);
      const lines = refs.filter((r) => asked.some((p) => r.split(" ")[1].startsWith(p)));
      return new Response(lines.map((l) => pkt(`${l}\n`)).join("") + "0000", { status: 200 });
    }
    if (host === "codeload.github.com") {
      if (typeof input.archive === "function") return input.archive();
      return new Response(new Uint8Array(input.archive ?? tgz([])), { status: 200 });
    }
    if (host === "api.osv.dev") return input.osv ? input.osv(JSON.parse(String(init.body))) : Response.json({});
    throw new Error(`unexpected host ${host}`);
  };
  return { fetch: doFetch as typeof fetch, calls };
}
