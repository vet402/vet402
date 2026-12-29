// Writes npm-shrinkwrap.json into a package that people start with npx, so that they get the versions of the release and
// not whatever its dependencies published since.
//   node ../../scripts/npm-shrinkwrap.mjs            from prepack. Does nothing unless npm is publishing.
//   node ../../scripts/npm-shrinkwrap.mjs --remove   from postpack
//   node scripts/npm-shrinkwrap.mjs --make <folder>  by hand and in the tests
// The file is not committed: `npm ci` would read it in place of package-lock.json. It is made while publishing, because the
// hashes of the other vet402 packages exist once they are on npm. Any doubt stops the release.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REGISTRY = "https://registry.npmjs.org/";
const [flag, folder] = process.argv.slice(2);
const dir = resolve(folder ?? ".");
const file = join(dir, "npm-shrinkwrap.json");
const publishing = process.env.npm_command === "publish";

rmSync(file, { force: true });
if (flag !== "--remove" && (flag === "--make" || publishing)) {
  const work = mkdtempSync(join(tmpdir(), "vet402-shrinkwrap-"));
  try {
    writeFileSync(file, make(work));
  } catch (e) {
    console.error(`npm-shrinkwrap.json was not made: ${e.stderr || e.message}`);
    process.exitCode = 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function make(work) {
  // npm hands its flags down as npm_config_*. Those of the publish (--tag, --dry-run) do not belong here.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_config_(?:tag|dry_run|global|prefix|omit|include)$/i.test(k)));
  const npm = (...args) => execFileSync("npm", args, { cwd: work, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const { devDependencies: _dev, scripts: _scripts, ...pkg } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  writeFileSync(join(work, "package.json"), JSON.stringify(pkg));
  const registry = npm("config", "get", "registry").trim();
  if (publishing && registry !== REGISTRY) throw new Error(`npm uses ${registry} and not ${REGISTRY}`);
  npm("install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-online");
  const text = readFileSync(join(work, "package-lock.json"), "utf8");
  const { packages } = JSON.parse(text);
  for (const name of Object.keys(pkg.dependencies)) if (!packages[`node_modules/${name}`]) throw new Error(`${name} is not in it`);
  for (const [place, p] of Object.entries(packages)) {
    if (place === "" || p.inBundle) continue;
    const name = p.name ?? place.slice(place.lastIndexOf("node_modules/") + "node_modules/".length);
    if (p.link || !p.resolved?.startsWith(registry) || !p.integrity?.startsWith("sha512-")) throw new Error(`${name} has no address or hash of the registry`);
    if (!/^(?:@vet402\/.+|vet402)$/.test(name)) continue;
    const onNpm = JSON.parse(npm("view", `${name}@${p.version}`, "dist.integrity", "--json", "--prefer-online"));
    if (onNpm !== p.integrity) throw new Error(`the hash of ${name}@${p.version} is not the one on npm`);
  }
  return text;
}
