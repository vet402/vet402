import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadRoles,
  parseHumanUsdToAtomic,
  parseRoleStopText,
  parseRolesFileJson,
  rolePolicyProblem,
  rolesPaths,
  utcDayId,
  isRoleAllowHostValid,
} from "../dist/roles-config.js";

function home() {
  const base = mkdtempSync(join(tmpdir(), "roles-sdk-"));
  const h = join(base, "h");
  mkdirSync(h, { recursive: true });
  return { base, home: h, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

function writeRoles(homeDir, body, mode = 0o600) {
  const p = rolesPaths(homeDir);
  mkdirSync(p.root, { recursive: true, mode: 0o700 });
  writeFileSync(p.rolesFile, `${JSON.stringify(body, null, 2)}\n`, { mode });
}

function writeStop(homeDir, text, mode = 0o600) {
  const p = rolesPaths(homeDir);
  mkdirSync(p.root, { recursive: true, mode: 0o700 });
  writeFileSync(p.stopFile, text, { mode });
}

function minimalBody(overrides = {}) {
  return {
    version: 1,
    machineMaxPerDayUsd: "2.00",
    roles: [
      {
        name: "weather",
        address: "0x1111111111111111111111111111111111111111",
        keyFile: "/unused",
        allowHosts: ["api.example.com"],
        maxPerDayUsd: "1.00",
      },
    ],
    ...overrides,
  };
}

test("parseHumanUsdToAtomic rejects zero, exponent, and too many decimals", () => {
  assert.equal(parseHumanUsdToAtomic("0.50"), 500000n);
  assert.equal(parseHumanUsdToAtomic("0"), null);
  assert.equal(parseHumanUsdToAtomic("1e2"), null);
  assert.equal(parseHumanUsdToAtomic("0.1234567"), null);
  assert.equal(parseHumanUsdToAtomic("-1"), null);
  assert.equal(parseHumanUsdToAtomic("１.00"), null);
  assert.equal(parseHumanUsdToAtomic("0．50"), null);
  assert.equal(parseHumanUsdToAtomic("1."), null);
  assert.equal(parseHumanUsdToAtomic("1E2"), null);
  assert.equal(parseHumanUsdToAtomic("1.000000"), 1000000n);
});

test("role allow host rejects trailing dot and userinfo", () => {
  assert.equal(isRoleAllowHostValid("api.example.com"), true);
  assert.equal(isRoleAllowHostValid("API.EXAMPLE.COM"), true);
  assert.equal(isRoleAllowHostValid("api.example.com."), false);
  assert.equal(isRoleAllowHostValid("user@host"), false);
  assert.equal(isRoleAllowHostValid("host/path"), false);
});

test("parseRolesFileJson enforces machine cap sum within one atomic unit", () => {
  const exact = minimalBody({
    machineMaxPerDayUsd: "1.00",
    roles: [
      { name: "a", address: "0x1111111111111111111111111111111111111111", keyFile: "/k1", allowHosts: ["h.example"], maxPerDayUsd: "0.50" },
      { name: "b", address: "0x2222222222222222222222222222222222222222", keyFile: "/k2", allowHosts: ["h.example"], maxPerDayUsd: "0.50" },
    ],
  });
  assert.ok(parseRolesFileJson(exact));
  const over = minimalBody({
    machineMaxPerDayUsd: "1.00",
    roles: [
      { name: "a", address: "0x1111111111111111111111111111111111111111", keyFile: "/k1", allowHosts: ["h.example"], maxPerDayUsd: "0.60" },
      { name: "b", address: "0x2222222222222222222222222222222222222222", keyFile: "/k2", allowHosts: ["h.example"], maxPerDayUsd: "0.60" },
    ],
  });
  assert.equal(parseRolesFileJson(over), null);
});

test("parseRoleStopText: five bad shapes block progress", () => {
  assert.deepEqual(parseRoleStopText("").ok, true);
  assert.equal(parseRoleStopText("weather\n").ok, true);
  assert.equal(parseRoleStopText("*\n").ok, true);
  assert.equal(parseRoleStopText("BAD\n").ok, false);
  assert.equal(parseRoleStopText("weather\n\n").ok, false);
  assert.equal(parseRoleStopText("weather").ok, false);
  assert.equal(parseRoleStopText("weather\r\n").ok, false);
});

test("rolePolicyProblem: five stop file failure modes mean roles_stopped", async () => {
  const { home: h, cleanup } = home();
  const key = join(h, "k");
  writeFileSync(key, "0x1234567890123456789012345678901234567890123456789012345678901234\n", { mode: 0o600 });
  const body = minimalBody({
    roles: [
      {
        name: "weather",
        address: "0x1111111111111111111111111111111111111111",
        keyFile: key,
        allowHosts: ["api.example.com"],
        maxPerDayUsd: "1.00",
      },
    ],
  });
  const grammarBad = ["BAD\n", "weather\n\n", "weather", "weather\r\n"];
  try {
    for (const text of grammarBad) {
      writeRoles(h, body);
      writeStop(h, text);
      const loaded = await loadRoles(rolesPaths(h));
      assert.equal(loaded.ok, true);
      const problem = rolePolicyProblem(loaded, "weather", "api.example.com", 1n, 0n, 0n, Date.now());
      assert.equal(problem, "roles_stopped");
    }
    writeRoles(h, body);
    writeStop(h, "weather\n", 0o644);
    chmodSync(rolesPaths(h).stopFile, 0o644);
    const loose = await loadRoles(rolesPaths(h));
    assert.equal(loose.ok, true);
    assert.equal(loose.state.stopFileReadable, false);
    assert.equal(rolePolicyProblem(loose, "weather", "api.example.com", 1n, 0n, 0n, Date.now()), "roles_stopped");
  } finally {
    cleanup();
  }
});

test("loadRoles: unknown stop role name invalidates stop file", async () => {
  const { home: h, cleanup } = home();
  const key = join(h, "k");
  writeFileSync(key, "0x1234567890123456789012345678901234567890123456789012345678901234\n", { mode: 0o600 });
  try {
    writeRoles(
      h,
      minimalBody({
        roles: [
          {
            name: "weather",
            address: "0x1111111111111111111111111111111111111111",
            keyFile: key,
            allowHosts: ["api.example.com"],
            maxPerDayUsd: "1.00",
          },
        ],
      }),
    );
    writeStop(h, "weathe\n");
    const loaded = await loadRoles(rolesPaths(h));
    assert.equal(loaded.ok, true);
    assert.equal(loaded.state.stopFileValid, false);
    assert.equal(rolePolicyProblem(loaded, "weather", "api.example.com", 1n, 0n, 0n, Date.now()), "roles_stopped");
    writeStop(h, "ghost\n");
    const ghost = await loadRoles(rolesPaths(h));
    assert.equal(ghost.ok, true);
    assert.equal(ghost.state.stopFileValid, false);
  } finally {
    cleanup();
  }
});

test("rolePolicyProblem rejects non-finite nowMs", async () => {
  const { home: h, cleanup } = home();
  const key = join(h, "k");
  writeFileSync(key, "0x1234567890123456789012345678901234567890123456789012345678901234\n", { mode: 0o600 });
  try {
    writeRoles(h, minimalBody({ roles: [{ ...minimalBody().roles[0], keyFile: key }] }));
    const loaded = await loadRoles(rolesPaths(h));
    assert.equal(rolePolicyProblem(loaded, "weather", "api.example.com", 1n, 0n, 0n, NaN), "day_invalid");
  } finally {
    cleanup();
  }
});

test("loadRoles rejects roles.json symlink", async () => {
  const { home: h, cleanup } = home();
  const key = join(h, "k");
  writeFileSync(key, "0x1234567890123456789012345678901234567890123456789012345678901234\n", { mode: 0o600 });
  const realDir = join(h, "real");
  mkdirSync(realDir, { recursive: true });
  const realRoles = join(realDir, "roles.json");
  writeFileSync(realRoles, `${JSON.stringify({ ...minimalBody(), roles: [{ ...minimalBody().roles[0], keyFile: key }] }, null, 2)}\n`, {
    mode: 0o600,
  });
  const p = rolesPaths(h);
  mkdirSync(p.root, { recursive: true, mode: 0o700 });
  const { symlinkSync } = await import("node:fs");
  symlinkSync(realRoles, p.rolesFile);
  try {
    const r = await loadRoles(p);
    assert.equal(r.ok, false);
    assert.equal(r.code, "roles_invalid");
  } finally {
    cleanup();
  }
});

test("loadRoles refuses loose permissions on roles.json", async () => {
  const { home: h, cleanup } = home();
  try {
    writeRoles(h, minimalBody(), 0o644);
    const r = await loadRoles(rolesPaths(h));
    assert.equal(r.ok, false);
    if (r.ok) assert.fail();
    assert.equal(r.code, "roles_invalid");
  } finally {
    cleanup();
  }
});

test("rolePolicyProblem: UTC day id flips at midnight boundary", () => {
  const newYear = Date.parse("2026-01-01T00:00:00.000Z");
  assert.equal(utcDayId(newYear - 1), "2025-12-31");
  assert.equal(utcDayId(newYear), "2026-01-01");
});

test("rolePolicyProblem: stop file invalid means stopped", async () => {
  const { home: h, cleanup } = home();
  const key = join(h, "k");
  writeFileSync(key, "0x1234567890123456789012345678901234567890123456789012345678901234\n", { mode: 0o600 });
  const body = minimalBody({
    roles: [
      {
        name: "weather",
        address: "0x1111111111111111111111111111111111111111",
        keyFile: key,
        allowHosts: ["api.example.com"],
        maxPerDayUsd: "1.00",
      },
    ],
  });
  try {
    writeRoles(h, body);
    writeStop(h, "INVALID\n");
    const loaded = await loadRoles(rolesPaths(h));
    assert.equal(loaded.ok, true);
    const problem = rolePolicyProblem(loaded, "weather", "api.example.com", 1n, 0n, 0n, Date.now());
    assert.equal(problem, "roles_stopped");
  } finally {
    cleanup();
  }
});

test("rolePolicyProblem: host and daily caps", async () => {
  const { home: h, cleanup } = home();
  const key = join(h, "k");
  writeFileSync(key, "0x1234567890123456789012345678901234567890123456789012345678901234\n", { mode: 0o600 });
  const body = minimalBody({
    machineMaxPerDayUsd: "1.00",
    roles: [
      {
        name: "weather",
        address: "0x1111111111111111111111111111111111111111",
        keyFile: key,
        allowHosts: ["api.example.com"],
        maxPerDayUsd: "0.50",
      },
    ],
  });
  try {
    writeRoles(h, body);
    const loaded = await loadRoles(rolesPaths(h));
    assert.equal(rolePolicyProblem(loaded, "weather", "evil.example", 1n, 0n, 0n, 0), "host_not_allowed");
    assert.equal(rolePolicyProblem(loaded, "weather", "api.example.com", 500000n, 0n, 0n, 0), null);
    assert.equal(rolePolicyProblem(loaded, "weather", "api.example.com", 1n, 500000n, 0n, 0), "role_max_per_day");
    assert.equal(rolePolicyProblem(loaded, "weather", "api.example.com", 1n, 0n, 1000000n, 0), "machine_max_per_day");
  } finally {
    cleanup();
  }
});

test("loadRoles rejects symlink ~/.vet402 root", async () => {
  const { home: h, cleanup } = home();
  const real = join(h, "real-vet402");
  mkdirSync(real, { mode: 0o700 });
  const link = join(h, ".vet402");
  const { symlinkSync } = await import("node:fs");
  symlinkSync(real, link);
  try {
    const r = await loadRoles(rolesPaths(h));
    assert.equal(r.ok, false);
    assert.equal(r.code, "roles_root_unsafe");
  } finally {
    cleanup();
  }
});