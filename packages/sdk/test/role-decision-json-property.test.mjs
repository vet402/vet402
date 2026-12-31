import assert from "node:assert/strict";
import test from "node:test";
import {
  parseRoleDecisionJson,
  __testOnlyJsonValuesEqual,
  __testOnlyTreeToComparable,
} from "../dist/role-decision-json.js";

function randomSafeInt() {
  const max = 9_007_199_254_090_991;
  const n = Math.floor(Math.random() * max * 2) - max;
  return n;
}

function randomString(len) {
  const chars = 'abcdefghijklmnopqrstuvwxyz_-/\\"';
  let s = "";
  for (let i = 0; i < len; i++) {
    if (Math.random() < 0.15) {
      const esc = ["\\n", "\\t", '\\"', "\\\\", "\\/", "\\u0070"][Math.floor(Math.random() * 6)];
      s += esc;
      continue;
    }
    s += chars[Math.floor(Math.random() * chars.length)];
  }
  return s;
}

function randomJsonValue(depth) {
  const pick = Math.floor(Math.random() * 5);
  if (depth <= 0 || pick === 0) {
    if (pick === 0 && Math.random() < 0.5) return randomSafeInt();
    return randomString(1 + Math.floor(Math.random() * 8));
  }
  if (pick === 1) return null;
  if (pick === 2) return Math.random() < 0.5;
  if (pick === 3) {
    const n = 1 + Math.floor(Math.random() * 4);
    const arr = [];
    for (let i = 0; i < n; i++) arr.push(randomJsonValue(depth - 1));
    return arr;
  }
  const n = 1 + Math.floor(Math.random() * 4);
  const o = {};
  const used = new Set();
  for (let i = 0; i < n; i++) {
    let k = randomString(1 + Math.floor(Math.random() * 6));
    while (used.has(k)) k = randomString(1 + Math.floor(Math.random() * 6));
    used.add(k);
    o[k] = randomJsonValue(depth - 1);
  }
  return o;
}

function onlySafeIntegersInTree(tree) {
  function walk(v) {
    if (v === null || typeof v === "boolean" || typeof v === "string") return true;
    if (typeof v === "number") return Number.isSafeInteger(v);
    if (Array.isArray(v)) return v.every(walk);
    return Object.values(v).every(walk);
  }
  return walk(tree);
}

test("property: parser matches JSON.parse for safe random documents (2000 cases)", () => {
  let ok = 0;
  for (let i = 0; i < 2500 && ok < 2000; i++) {
    const obj = randomJsonValue(4);
    const text = JSON.stringify(obj);
  if (!onlySafeIntegersInTree(obj)) continue;
    let reference;
    try {
      reference = JSON.parse(text);
    } catch {
      continue;
    }
    const parsed = parseRoleDecisionJson(text);
    assert.equal(parsed.ok, true, text);
    const ours = __testOnlyTreeToComparable(parsed.value);
    assert.ok(__testOnlyJsonValuesEqual(ours, reference), text);
    ok += 1;
  }
  assert.ok(ok >= 2000);
});

test("property: parser rejects when JSON.parse rejects", () => {
  const garbage = [
    "",
    "{",
    '{"a":}',
    '{"a":1,}',
    '{"a":\x01}',
    '{"a":"\\u12"}',
    '{"a":1}{"b":2}',
    "\uFEFF{\"a\":1",
    "\uFEFF{\"a\":1}",
    '{"a":1,"a":2}',
  ];
  for (const text of garbage) {
    let refOk = true;
    try {
      JSON.parse(text);
    } catch {
      refOk = false;
    }
    const parsed = parseRoleDecisionJson(text);
    if (!refOk) {
      assert.equal(parsed.ok, false, text);
    }
  }
});

test("property: __proto__ object key matches JSON.parse round-trip", () => {
  const text = '{"__proto__":1}';
  const parsed = parseRoleDecisionJson(text);
  assert.equal(parsed.ok, true);
  const reference = JSON.parse(text);
  const ours = __testOnlyTreeToComparable(parsed.value);
  assert.ok(__testOnlyJsonValuesEqual(ours, reference));
});