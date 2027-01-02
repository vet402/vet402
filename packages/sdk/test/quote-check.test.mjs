import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkQuotes, fillQuotes, formatQuoteSources, sha256Utf8Body } from "../dist/quote-check.js";

const fill = (template, bodies, allow_numbers) =>
  fillQuotes({
    template,
    sources: Object.fromEntries(Object.entries(bodies).map(([k, body]) => [k, { body }])),
    allow_numbers,
  });
function filled(template, bodies, allow) {
  const r = fill(template, bodies, allow);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.answer;
}
function edited(answer, bodies, fn) {
  const copy = structuredClone(answer);
  fn(copy);
  return checkQuotes({ answer: copy, bodies });
}
const problemsOf = (r) => {
  assert.equal(r.ok, false, JSON.stringify(r));
  return r.problems;
};

function random(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) | 0;
    return ((s ^ (s >>> 13)) >>> 0) / 4294967296;
  };
}

// CPU time, so other work on the machine does not count.
const cpuMs = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

test("T1: a changed digit, letter, sign, point or digit width never matches", () => {
  const bodies = { w: '{"n":21.4,"m":-1,"s":"dry"}' };
  const a = filled("t {{w#/n}} u {{w#/m}} v {{w#/s}}", bodies);
  assert.equal(a.text, "t 21.4 u -1 v dry");
  assert.equal(checkQuotes({ answer: a, bodies }).verdict, "match");
  const swap = (i, value) => (x) => {
    const q = x.quotes[i];
    x.text = x.text.slice(0, q.start) + value + x.text.slice(q.end);
    q.value = value;
  };
  for (const [i, v] of [[0, "22.4"], [0, "2.14"], [0, "２1.4"], [1, "+1"], [1, "−1"], [2, "dri"]]) {
    const r = edited(a, bodies, swap(i, v));
    assert.equal(r.verdict, "mismatch", v);
    assert.equal(r.items[i].state, "changed");
  }
});

test("T2: numbers keep the characters of the body", () => {
  for (const n of ["1.10", "1e3", "1E+3", "-0", "12345678901234567890", "0.1", "-2.50"]) {
    const bodies = { w: `{"x": ${n} }` };
    const a = filled("is {{w#/x}} now", bodies);
    assert.equal(a.text, `is ${n} now`);
    assert.equal(a.quotes[0].value, n);
  }
});

test("T3: one added space in the body is source_changed even when the value is the same", () => {
  const a = filled("{{w#/n}}", { w: '{"n":21.4}' });
  const r = checkQuotes({ answer: a, bodies: { w: '{"n": 21.4}' } });
  assert.equal(r.verdict, "mismatch");
  assert.equal(r.items[0].state, "source_changed");
});

test("T4: numbers outside the quotes are refused, or listed when the caller allows them", () => {
  const bodies = { w: '{"n":5}' };
  const a = filled("val {{w#/n}}", bodies);
  for (const tail of [" about 30", " twelve", " 三", " ½", " ٣", " a dozen", " ３"]) {
    const r = edited(a, bodies, (x) => { x.text += tail; });
    assert.equal(r.verdict, "mismatch", tail);
    assert.ok(r.problems.includes("extra_number"));
    assert.deepEqual(problemsOf(fill(`val {{w#/n}}${tail}`, bodies)), ["extra_number"]);
  }
  const ok = filled("about 30 and {{w#/n}}", bodies, ["30"]);
  assert.deepEqual(ok.unquoted_numbers, ["30"]);
  assert.deepEqual(checkQuotes({ answer: ok, bodies }).unquoted_numbers, ["30"]);
  // A second 30, a changed sign and a removed entry are all changes.
  assert.equal(edited(ok, bodies, (x) => { x.text += " of 30"; }).verdict, "mismatch");
  assert.equal(edited(ok, bodies, (x) => { x.unquoted_numbers = []; }).verdict, "mismatch");
  assert.deepEqual(problemsOf(fill("at -30 and {{w#/n}}", bodies, ["30"])), ["extra_number"]);
});

test("T4b: a sign, point or digit glued to a quote is a different number", () => {
  const bodies = { w: '{"n":5,"m":234,"s":"7 days"}' };
  for (const t of [
    "is -{{w#/n}}", "is −{{w#/n}}", "is .{{w#/n}}", "is minus {{w#/n}}", "マイナス{{w#/n}}",
    "{{w#/n}}{{w#/m}}", "{{w#/n}},{{w#/m}}", "{{w#/n}}.{{w#/m}}", "{{w#/n}}e{{w#/m}}", "-{{w#/s}}",
  ]) {
    assert.ok(problemsOf(fill(t, bodies)).some((p) => p.startsWith("quote_glued_to_number")), t);
  }
  for (const t of ["{{w#/n}}, {{w#/m}}.", "気温は{{w#/n}}度", "({{w#/n}})", "${{w#/n}}", "- {{w#/n}}"]) filled(t, bodies);
  const a = filled("is x{{w#/n}}", bodies);
  const r = edited(a, bodies, (x) => { x.text = "is -5"; });
  assert.equal(r.items[0].state, "match");
  assert.equal(r.verdict, "mismatch");
});

test("T4c: signs of other alphabets and marks drawn over a quote are caught, and ordinary writing is not", () => {
  const bodies = { a: '{"n":5,"s":"dry","e":"e\\u0301"}', b: '{"m":3}' };
  const glued = [
    "{{a#/n}}e\u207b{{b#/m}}", "{{a#/n}}e\u207a{{b#/m}}", "\u207b{{a#/n}}", "\u00b1{{a#/n}}", "\u221a{{a#/n}}",
    "\u2796{{a#/n}}", "-\u0338{{a#/n}}", "\u30fc{{a#/n}}", "x \u30fc{{a#/n}}",
    ...["\u221b", "\u221c", "\u2052", "\u2238", "\u2296", "\u02d7", "\u02d6", "\u00d7", "\u00f7", "\u2797", "\u00ac", "\u02c9", "温度ー", "\u{1f4a7}"]
      .map((c) => `${c}{{a#/n}}`),
    ...["\u2044", "\u2215", "\u00d7", "\u00f7", "\uff0f", "\u00b7", "\u207b", "x", "X", "\uff58", "\u0445", "\u2093", "\u{1d465}", "\uff45", "\u0435", "\u212f", "\u{1d452}", "O", "l", "\u03bf", "点", "割", "點", "奌", "の", "점",
      "*", ":", "'", "/-", "+"]
      .map((c) => `{{a#/n}}${c}{{b#/m}}`),
    "{{a#/n}}\u0338", "{{a#/n}}\u20e0", "{{a#/s}}\u0338", `-${"\u0338".repeat(90)}{{a#/n}}`,
  ];
  for (const t of glued) {
    const p = problemsOf(fill(t, bodies));
    assert.ok(p.some((x) => x.startsWith("quote_glued_to_number")), `${JSON.stringify(t)} ${p}`);
  }
  const fine = [
    "コーヒー{{a#/n}}杯", "人々{{a#/n}}人", "ｺｰﾋｰ{{a#/n}}", "気温が{{a#/n}}度", "気温か\u3099{{a#/n}}度", "| {{a#/n}} |{{b#/m}}|", "n={{a#/n}}", "{{b#/m}}〜{{a#/n}}",
    "${{a#/n}}", "({{a#/n}})", "- {{a#/n}}", "{{a#/e}}", "{{a#/n}}%", "{{a#/n}}°C", "{{a#/n}}.", "幅／{{a#/n}}", "**{{a#/n}}**", "{{a#/n}}-day", "「{{a#/n}}」", "a:{{a#/n}}, b:{{b#/m}}",
    "{{a#/n}}月{{b#/m}}日", "{{a#/n}}時{{b#/m}}分", "{{a#/n}}人{{b#/m}}人", "{{a#/n}}と{{b#/m}}", "{{a#/n}}월{{b#/m}}일", "x{{a#/n}}", "{{a#/n}}x", "{{a#/n}} x {{b#/m}}", "{{a#/n}}～{{b#/m}}",
    "{{a#/n}}, {{b#/m}}", "{{a#/n}}→{{b#/m}}", "¥{{a#/n}}", "{{a#/n}}円", "\u{1f4a7} {{a#/n}}", "**{{a#/n}}** / {{b#/m}}", "x\n{{a#/n}}\ny",
  ];
  for (const t of fine) assert.equal(fill(t, bodies).ok, true, `${t} ${JSON.stringify(fill(t, bodies).problems)}`);
  const one = { a: bodies.a };
  assert.equal(edited(filled("{{a#/n}}", one), one, (x) => { x.text += "\u0338"; }).verdict, "mismatch");
});

test("T8b: long lists of other numbers are refused or read quickly", () => {
  const bodies = { a: '{"n":0}' };
  const t0 = cpuMs();
  const list = Array.from({ length: 9000 }, (_, i) => String(i + 1));
  assert.equal(fill(`${[...list].reverse().join(" ")} {{a#/n}}`, bodies, list).ok, true);
  assert.deepEqual(problemsOf(fill("{{a#/n}}", bodies, Array.from({ length: 10_001 }, () => "1"))), ["allow_numbers_invalid"]);
  assert.deepEqual(problemsOf(fill(`${"1 ".repeat(10_001)}{{a#/n}}`, bodies, ["1"])), ["too_many_unquoted_numbers"]);
  const nine = Object.fromEntries([..."abcdefghi"].map((k) => [k, '{"n":0}']));
  assert.deepEqual(problemsOf(fill("{{a#/n}}", nine)), ["too_many_sources"]);
  assert.deepEqual(problemsOf(fill("{{a#/n}}", bodies, ["1".repeat(201)])), ["allow_numbers_invalid"]);
  for (const n of [3, 5_000_000]) {
    const answer = { ...filled("{{a#/n}}", bodies), unquoted_numbers: new Array(n) };
    assert.equal(checkQuotes({ answer, bodies }).verdict, "unreadable");
  }
  assert.ok(cpuMs() - t0 < 1000, `${cpuMs() - t0} ms`);
});

test("T4e: a number word between two quotes is refused as a number of its own", () => {
  const bodies = { a: '{"n":5}', b: '{"m":3}' };
  for (const c of ["万", "億"]) assert.ok(problemsOf(fill(`{{a#/n}}${c}{{b#/m}}`, bodies)).some((p) => p.startsWith("extra_number")), c);
});

test("T4d: what follows a number is checked on its own", () => {
  for (const c of ["\u00d7", "\u2044", "\u207b", "\u221b"]) {
    assert.ok(problemsOf(fill(`{{a#/n}}${c}`, { a: '{"n":5}' })).some((p) => p.startsWith("quote_glued_to_number")), c);
  }
  // These values do not start as a number, and together with the 5 before them they are another number.
  for (const v of [",000", "x3", "e3", ":30", "/3", "e-3", "e+3"]) {
    const bodies = { a: '{"n":5}', s: JSON.stringify({ v }) };
    assert.ok(problemsOf(fill("{{a#/n}}{{s#/v}}", bodies)).some((p) => p.startsWith("quote_glued_to_number")), v);
    assert.equal(fill("{{a#/n}} {{s#/v}}", bodies).ok, true, v);
  }
  for (const v of ["7x", "7e", "7,", "7/"]) {
    const bodies = { a: '{"n":5}', s: JSON.stringify({ v }) };
    assert.ok(problemsOf(fill("{{s#/v}}{{a#/n}}", bodies)).some((p) => p.startsWith("quote_glued_to_number")), v);
    assert.equal(fill("{{s#/v}} {{a#/n}}", bodies).ok, true, v);
  }
});

test("T5: JSON Pointer follows RFC 6901", () => {
  const bodies = { s: '{"a/b":"slash","~x":"tilde","~1":"both","":"empty","o":{"":"inner"},"items":["p","q"],"__proto__":"own","~2":"bad","~":"bad"}' };
  for (const [p, v] of [
    ["/a~1b", "slash"], ["/~0x", "tilde"], ["/~01", "both"], ["/", "empty"], ["/o/", "inner"], ["/items/1", "q"], ["/__proto__", "own"],
  ]) {
    assert.equal(filled(`{{s#${p}}}`, bodies).text, v, p);
  }
  for (const p of ["//", "/items/01", "/items/-", "/items/2", "/items/length", "/~2", "/~", "/constructor", "/a~1b/0"]) {
    assert.deepEqual(problemsOf(fill(`{{s#${p}}}`, bodies)), [`pointer_missing:s#${p}`]);
  }
  for (const p of ["/o", "/items"]) assert.deepEqual(problemsOf(fill(`{{s#${p}}}`, bodies)), [`not_quotable:s#${p}`]);
});

test("T5b: bodies and values that cannot be read one way are refused", () => {
  for (const [body, problem] of [
    ['{"x":1,"x":2}', "source_duplicate_key:s"],
    ['{"x":1} 2', "source_json_invalid:s"],
    ["{x:1}", "source_json_invalid:s"],
    ['{"x":"\ud800"}', "source_body_invalid:s"],
  ]) assert.deepEqual(problemsOf(fill("{{s#/x}}", { s: body })), [problem]);
  for (const v of ["null", '""', '"a\\nb"', '"a\\u202eb"', '"a\\u200bb"', '"\\ud800"', JSON.stringify("x".repeat(201))]) {
    assert.deepEqual(problemsOf(fill("{{s#/x}}", { s: `{"x":${v}}` })), ["not_quotable:s#/x"], v);
  }
});

test("T6: an answer whose shape is off is unreadable", () => {
  const bodies = { w: '{"n":12,"k":3}', z: '{"n":1}' };
  const a = filled("a {{w#/n}} b {{w#/k}}", bodies);
  assert.deepEqual(a.sources.map((s) => s.name), ["w"]);
  const cases = {
    overlap: (x) => { x.quotes[1].start = 3; },
    reversed: (x) => { x.quotes.reverse(); },
    outside: (x) => { x.quotes[1].end = 999; },
    empty_range: (x) => { x.quotes[0].end = x.quotes[0].start; },
    twice: (x) => { x.quotes.push({ ...x.quotes[1] }); },
    none: (x) => { x.quotes = []; },
    extra_field: (x) => { x.note = "ok"; },
    extra_quote_field: (x) => { x.quotes[0].note = "ok"; },
    extra_source_field: (x) => { x.sources[0].note = "ok"; },
    source_twice: (x) => { x.sources.push({ ...x.sources[0] }); },
    unused_source: (x) => { x.sources.push({ name: "z", sha256: sha256Utf8Body(bodies.z) }); },
    no_source: (x) => { x.sources = []; },
    hidden_character: (x) => { x.text += "\u202e"; },
    version: (x) => { x.v = 2; },
  };
  for (const [name, fn] of Object.entries(cases)) assert.equal(edited(a, bodies, fn).verdict, "unreadable", name);
  for (const answer of [null, [], "x", 1, undefined]) assert.equal(checkQuotes({ answer, bodies }).verdict, "unreadable");
  const missing = checkQuotes({ answer: a, bodies: {} });
  assert.equal(missing.verdict, "mismatch");
  assert.ok(missing.items.every((i) => i.state === "missing_body"));
});

test("T6b: a quote that names another kind does not match", () => {
  const bodies = { w: '{"n":12}' };
  const r = edited(filled("{{w#/n}}", bodies), bodies, (x) => { x.quotes[0].kind = "string"; });
  assert.equal(r.verdict, "mismatch");
});

test("T7: every filled answer matches, and every single change to a quote or a body does not", () => {
  const rnd = random(9001);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const value = () =>
    pick([
      () => String(Math.floor(rnd() * 1e6)),
      () => `-${(rnd() * 100).toFixed(2)}`,
      () => `${Math.floor(rnd() * 9) + 1}e${Math.floor(rnd() * 20)}`,
      () => JSON.stringify(pick(["dry", "雨 のち 晴れ", "42 days", 'a "b" \\ c', "{{w#/v0}}", "💧"])),
      () => pick(["true", "false"]),
    ])();
  for (let round = 0; round < 500; round++) {
    const n = 1 + Math.floor(rnd() * 4);
    const bodies = { w: `{${Array.from({ length: n }, (_, i) => `"v${"abcd"[i]}": ${value()}`).join(", ")}}` };
    const a = filled(Array.from({ length: n }, (_, i) => `w {{w#/v${"abcd"[i]}}}`).join(" "), bodies);
    assert.equal(checkQuotes({ answer: a, bodies }).verdict, "match");
    const q = Math.floor(rnd() * n);
    const at = a.quotes[q].start + Math.floor(rnd() * (a.quotes[q].end - a.quotes[q].start));
    const flip = (s, i) => s.slice(0, i) + (s[i] === "q" ? "r" : "q") + s.slice(i + 1);
    const bad = [
      (x) => { x.text = flip(x.text, at); },
      (x) => { x.quotes[q].value = flip(x.quotes[q].value, 0); },
      (x) => { x.quotes[q].pointer += "x"; },
      (x) => { x.sources[0].sha256 = x.sources[0].sha256.replace(/^./, (c) => (c === "0" ? "1" : "0")); },
    ];
    for (const fn of bad) assert.notEqual(edited(a, bodies, fn).verdict, "match");
    const cut = Math.floor(rnd() * bodies.w.length);
    assert.notEqual(checkQuotes({ answer: a, bodies: { w: flip(bodies.w, cut) } }).verdict, "match");
  }
});

test("T8: size limits hold, nothing throws, and a large body is read once", () => {
  assert.deepEqual(problemsOf(fill("{{s#/0}}", { s: "[".repeat(10_000) + "]".repeat(10_000) })), ["source_depth_exceeded:s"]);
  assert.deepEqual(problemsOf(fill("{{s#/a}}", { s: " ".repeat(1024 * 1024 + 1) })), ["source_body_too_large:s"]);
  assert.deepEqual(problemsOf(fill("{{s#/a}}".repeat(1001), { s: '{"a":"x"}' })), ["too_many_quotes"]);
  const big = `{"pad":"${"x".repeat(900_000)}","a":"x"}`;
  const cost = (holes) => {
    const t0 = cpuMs();
    const a = filled("{{s#/a}} ".repeat(holes), { s: big });
    assert.equal(checkQuotes({ answer: a, bodies: { s: big } }).verdict, "match");
    return cpuMs() - t0;
  };
  cost(1);
  const one = cost(1);
  const many = cost(1000);
  // Reading the body once per quote would cost about 1000 times as much.
  assert.ok(many < one * 20 + 200, `${one} ms for one quote, ${many} ms for 1000`);
  for (const input of [undefined, null, 1, {}, { template: "x" }, { template: "{{s#/a}}", sources: { s: null } }, { template: "{{s#/a}}", sources: [] }]) {
    assert.equal(fillQuotes(input).ok, false);
    assert.equal(checkQuotes(input).verdict, "unreadable");
  }
});

test("T9: a value is never read as another hole, and a hole with a typing mistake is refused", () => {
  const bodies = { s: '{"note":"value {{other#/x}} and 99"}' };
  assert.equal(filled("{{s#/note}}", bodies).text, "value {{other#/x}} and 99");
  for (const t of ["{{s#/note}} {{S#/x}}", "{{s#/note}} {{s/x}}", "{{s#/note}} }}", "{{ s#/note }} {{s#/note}}"]) {
    assert.deepEqual(problemsOf(fill(t, bodies)), ["hole_unreadable"], t);
  }
  assert.deepEqual(problemsOf(fill("no holes", bodies)), ["no_quotes"]);
  assert.deepEqual(problemsOf(fill("{{t#/x}}", bodies)), ["source_missing:t"]);
});

test("T10: the hash is over the UTF-8 bytes, and the package does not export this yet", () => {
  const text = '{"k":"雨"}';
  assert.equal(sha256Utf8Body(text), createHash("sha256").update(new TextEncoder().encode(text)).digest("hex"));
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.equal(/quote-check|extractSurfaceNumbers/.test(read("../package.json") + read("../src/index.ts")), false);
});

test("T11: the footnote names the source, the place, the value and the hash", () => {
  const body = '{"daily":[{"max":21.4}]}';
  const a = filled("{{weather#/daily/0/max}} F", { weather: body });
  assert.equal(formatQuoteSources(a), `[1] weather /daily/0/max = 21.4 (sha256 ${sha256Utf8Body(body).slice(0, 12)}…)`);
});
