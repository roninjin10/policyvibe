import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync as read,
  mkdtempSync,
  writeFileSync,
  existsSync,
  rmSync,
  readdirSync as ls,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { lower, sourcePosition } from "policyvibe/lower";
import { inspect } from "../src/lower.mjs";
import { hasDiagnostic, main } from "../bin/policyvibe.mjs";

const run = (...args) =>
  spawnSync(process.execPath, ["bin/policyvibe.mjs", ...args], {
    encoding: "utf8",
  });
const load = (s) => lower({ fileName: "sample.policy", source: s });
function assertProjection(source) {
  const result = load(source),
    lineBreak = /\r\n|[\r\n\u2028\u2029]/g,
    original = source.split(lineBreak),
    lowered = result.code.split(lineBreak);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.code.match(lineBreak), source.match(lineBreak));
  assert.equal(lowered.length, original.length);
  assert.ok(result.segments.length > 0);
  for (const { source: s, lowered: l } of result.segments) {
    assert.equal(l.line, s.line);
    assert.ok(s.length > 0);
    assert.equal(l.length, s.length);
    const copied = original[s.line - 1].slice(
      s.column - 1,
      s.column - 1 + s.length,
    );
    assert.equal(copied.length, s.length);
    assert.equal(
      lowered[l.line - 1].slice(l.column - 1, l.column - 1 + l.length),
      copied,
    );
    for (let offset = 0; offset < l.length; offset++)
      assert.deepEqual(
        sourcePosition(result.segments, l.line, l.column + offset),
        {
          line: s.line,
          column: s.column + offset,
        },
      );
  }
  return result;
}

for (const name of ["billing", "healthcare"])
  test("VIP-84 copied spans reconstruct original text in " + name, () => {
    const source = read("examples/" + name + ".policy", "utf8");
    assert.deepEqual(assertProjection(source), load(source));
  });

test("shifted action bodies map UTF-16 columns after an emoji", () => {
  const source =
    'action greet() public unaudited reason "test" { return "💬東京" }';
  const { code, segments } = assertProjection(source);
  const column = code.indexOf("東京") + 1;
  assert.ok(column > 0);
  assert.deepEqual(sourcePosition(segments, 1, column), {
    line: 1,
    column: source.indexOf("東京") + 1,
  });
});

test("ordinary Vibe syntax and contextual identifiers survive byte-for-byte", () => {
  const source = [
    'import { Option } from "effect"',
    "export brand Size = number where (n) => n > 0",
    "schema Box { size: Size }",
    "error Empty {}",
    "service Flag: { ok: boolean } {}",
    "/*",
    "action hidden() {",
    "} */",
    "effect function read(action: number) {",
    "  const entity = { role: action }",
    "  return match (entity.role) { when 0: false; default: true; }",
    "}",
    "const text = `",
    "role Never",
    "`",
    "const braces = /[{}]/g",
    "",
  ].join("\r\n");
  assert.deepEqual(load(source).diagnostics, []);
  assert.equal(load(source).code, source);
});
const codes = (params, body, prefix = "") =>
  load(
    prefix +
      "action f(" +
      params +
      ') public unaudited reason "x" {\n  ' +
      body +
      "\n}\n",
  ).diagnostics.map((d) => d.code);
test("regexp literals in operand positions keep delimiters paired", () => {
  for (const operator of ["<", ">", "<=", ">="]) {
    const body = `return n ${operator} /[}]/.source.length`;
    assert.deepEqual(codes("n: number", body), [], body);
  }
  for (const body of [
    'return s !== "" && /[{]/.test(s)',
    'return s === "" || /[}]/.test(s)',
    'return s ? /[{"]/.test(s) : false',
    "const t = s; /[(]/.test(t)",
    "if (s) { /[{]/.test(s) }",
    "if (s) {} /[{]/.test(s)",
    "return s && /=[{]/.test(s)",
    "return `${/[{]/.test(s)}`",
  ])
    assert.deepEqual(codes("s: string", body), [], body);
});
test("division after an operand is not scanned as a regexp", () => {
  for (const body of [
    "return { half: n / 2 }",
    "return match (n) { when 1: 2; default: 4; } / 2",
    "return { half: (n + 1) / 2 }",
    "return { half: [n][0] / 2 }",
    "const o = { in: n }\n  return { half: o.in / 2 }",
  ])
    assert.deepEqual(codes("n: number", body), [], body);
});
test("computed field selection distinguishes fixed and dynamic keys", () => {
  const entity =
    "entity Row scoped by tenant { @pii email: string; @public label: string }\n";
  const select = (key) =>
    codes("row: Row, key: string", "return row[" + key + "]", entity);
  assert.deepEqual(select('"label"'), []);
  assert.deepEqual(select('"email"'), ["PV2001"]);
  assert.deepEqual(select("key"), ["PV2001"]);
});
test("array destructuring does not depend on binding names", () => {
  const entity = "entity Row scoped by tenant { @pii email: string }\n";
  for (const name of ["email", "label"]) {
    const check = (pattern, value) =>
      codes(
        "row: Row",
        "const " + pattern + " = " + value + "\n  return " + name,
        entity,
      );
    assert.deepEqual(check("[" + name + "]", '["public"]'), []);
    assert.deepEqual(check("[" + name + ' = "none"]', '["public"]'), []);
    assert.deepEqual(check("[[" + name + "]]", '[["public"]]'), []);
    assert.deepEqual(
      check("{ values: [" + name + "] }", '{ values: ["public"] }'),
      [],
    );
    assert.deepEqual(check("[" + name + "]", "[row.email]"), ["PV2001"]);
  }
});
test("a recovery binding is visible only inside its handler", () => {
  assert.deepEqual(
    codes(
      "n: number",
      "const v = try parse(n) catch (e) => 0\n  return [v].map((e) => e + 1)",
    ),
    [],
  );
  assert.deepEqual(
    codes("e: number", "const v = try parse(e) catch (e) => 0\n  return e + v"),
    [],
  );
  for (const handler of [
    "e.message",
    'n > 0 ? e.message : ""',
    'n > 0 ? "" : e.message',
  ])
    assert.deepEqual(
      codes("n: number", "return try parse(n) catch (e) => " + handler),
      ["PV2002"],
      handler,
    );
});
test("a missing temporary file preserves compiler failure and permits retry", async (t) => {
  const dir = mkdtempSync("pv-cleanup-"),
    a = dir + "/a.policy",
    b = dir + "/b.policy";
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of [a, b]) writeFileSync(file, "export const value = 1\n");
  const compile = (command, args, options, done) => {
    assert.ok(existsSync(b + ".vibe"));
    rmSync(a + ".vibe");
    setImmediate(done, { code: 1 }, "", "controlled compiler failure");
  };
  await assert.rejects(main(["check", a, b], compile), {
    message: "controlled compiler failure",
  });
  assert.equal(existsSync(b + ".vibe"), false);
  const retry = run("check", a, b);
  assert.equal(retry.status, 0, retry.stderr);
});
for (const signal of ["SIGINT", "SIGTERM"])
  test(signal + " during compilation removes generated files", async () => {
    const dir = mkdtempSync("pv-interrupt-"),
      file = dir + "/rate.policy";
    const work = () =>
      existsSync(".policyvibe")
        ? ls(".policyvibe").filter((p) => p.startsWith("work-"))
        : [];
    try {
      writeFileSync(file, "export function double(n:number) { return n*2 }\n");
      const before = work(),
        args = ["bin/policyvibe.mjs", "check", file],
        child = spawn(process.execPath, args, {
          stdio: "ignore",
          timeout: 10000,
        }),
        exited = once(child, "exit");
      while (
        !existsSync(file + ".vibe") &&
        child.exitCode === null &&
        child.signalCode === null
      )
        await delay(2);
      assert.equal(child.kill(signal), true);
      assert.deepEqual(await exited, [null, signal]);
      assert.equal(existsSync(file + ".vibe"), false);
      assert.deepEqual(work(), before);
      assert.equal(run("check", file).status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
test("diagnostic code and exact position must match on one line", () => {
  const matches = (log) =>
    hasDiagnostic(log, "a.policy", { line: 2, column: 1, code: "PV1001" });
  assert.ok(matches("a.policy:2:1 - PV1001 missing role"));
  assert.ok(!matches("a.policy:2:12 - PV1001 missing role"));
  assert.ok(
    !matches("a.policy:2:1 - PV1002 audit\na.policy:3:1 - PV1001 role"),
  );
  assert.ok(!matches("a.policy:2:1 - PV10010 other"));
  assert.ok(
    hasDiagnostic("a.policy:2:1: error TS2322: mismatch", "a.policy", {
      line: 2,
      column: 1,
      code: "TS2322",
    }),
  );
});
const expected = JSON.parse(read("test/rejections.json"));
for (const [name, { code, line, column }] of Object.entries(expected))
  test("compiler rejects " + name + " at original position", () => {
    const file = "test/fixtures/bad-" + name + ".policy";
    if (code.startsWith("PV")) {
      const r = lower({ fileName: file, source: read(file, "utf8") });
      assert.equal(r.code, "");
      assert.deepEqual(r.segments, []);
      assert.ok(
        r.diagnostics.some(
          (d) => d.code === code && d.line === line && d.column === column,
        ),
        JSON.stringify(r.diagnostics),
      );
    } else {
      const r = run("check", file);
      assert.equal(r.status, 1);
      assert.ok(
        hasDiagnostic(r.stderr, file, { code, line, column }),
        r.stderr,
      );
    }
  });
test("the matrix includes transitive permissions and scoped targets", () => {
  const m = inspect({
    fileName: "billing.policy",
    source: read("examples/billing.policy", "utf8"),
  }).matrix;
  assert.deepEqual(m.actions[0].acceptedRoles, ["BillingRefund", "Admin"]);
  assert.deepEqual(m.actions[0].tenantParameters, ["invoice"]);
  assert.deepEqual(m.actions[0].auditPhases, ["before", "after"]);
  assert.equal(
    m.entities[0].fields.find((f) => f.name === "cardToken").classification,
    "secret",
  );
  assert.equal(m.redactors[0].from, "pii");
});
test("generated declarations cannot collide with policy names", () => {
  for (const source of [
    "entity Tenant scoped by tenant {}",
    "global entity Tenant {}\nentity Row scoped by tenant {}",
    "entity Row scoped by tenant {}\nentity RowId scoped by tenant {}",
    "role loadRow\nentity Row scoped by tenant {}",
    "brand RowId = string\nentity Row scoped by tenant {}",
  ]) {
    const result = load(source);
    assert.ok(
      result.diagnostics.some((d) => d.code === "PV0002"),
      source,
    );
    assert.equal(result.code, "");
    assert.deepEqual(result.segments, []);
  }
  assert.deepEqual(load("global entity Tenant {}").diagnostics, []);
});
test("role cycles and duplicate policy clauses are rejected", () => {
  assert.ok(
    load("role A inherits B\nrole B inherits A").diagnostics.some(
      (d) => d.code === "PV1003",
    ),
  );
  assert.ok(
    load(
      'action who() public public unaudited reason "test" {}',
    ).diagnostics.some((d) => d.code === "PV0001"),
  );
});
test("declared sink accepts wrapped PII, rejects wrapped secrets", () => {
  const header =
    'entity Row scoped by tenant { @pii email: string; @secret key: string }\nsink Vault.write allows @pii\naction store(row: Row) public audited as "archive.store" {\n';
  assert.deepEqual(
    load(header + "  Vault.write(row.email)\n}").diagnostics,
    [],
  );
  assert.ok(
    load(header + "  Vault.write(row.key)\n}").diagnostics.some(
      (d) => d.code === "PV2001",
    ),
  );
});
test("Vibe checks a refined scalar, loop, effect handler and match over classified records", () => {
  const r = run("check", "test/fixtures/good-composition.policy");
  assert.equal(r.status, 0, r.stderr);
});
test("classification survives alternate match results and loader aliases are rejected", () => {
  const start =
    'entity Meter scoped by tenant { @pii owner: string; mode: string }\naction read(meter: Meter) public audited as "read" {\n';
  assert.ok(
    load(
      start +
        ' return match (meter.mode) { when "open": meter.owner; default: "closed"; }\n}',
    ).diagnostics.some((d) => d.code === "PV2001"),
  );
  assert.ok(
    load(
      start + " const get = loadMeter\n return meter.id\n}",
    ).diagnostics.some((d) => d.code === "PV1004"),
  );
});
test("relative imports resolve and compilation preserves an existing sibling", () => {
  const dir = mkdtempSync("pv-imports-");
  try {
    const library = dir + "/rate.policy",
      client = dir + "/client.policy";
    writeFileSync(library, "export function double(n:number) { return n*2 }\n");
    writeFileSync(
      client,
      'import {double} from "./rate.policy.vibe"\naction quote(n:number) public unaudited reason "public formula" { return double(n) }\n',
    );
    const r = run("check", library, client);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(library + ".vibe"), false);
    writeFileSync(client + ".vibe", "owned by the application");
    assert.equal(run("check", library, client).status, 1);
    assert.equal(read(client + ".vibe", "utf8"), "owned by the application");
    assert.equal(existsSync(library + ".vibe"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("escaped permission separators preserve lines and values", () => {
  for (const escape of ["\\u2028", "\\u2029"]) {
    const permission = `"a${escape}b"`;
    const { code } = assertProjection(
      `role R grants ${permission}\nconst keep = true`,
    );
    assert.equal(code.split(permission).length, 3);
  }
});

test("action headers and copied bodies retain ECMAScript line breaks", () => {
  for (const end of ["\r", "\n", "\r\n", "\u2028", "\u2029"]) {
    const body = 'public unaudited reason "health" { return true }';
    const source = ["action ping()", body, "const ok = true;"].join(end);
    const { code, segments } = assertProjection(source);
    const column = code.split(end)[1].indexOf("return") + 1;
    assert.deepEqual(sourcePosition(segments, 2, column), {
      line: 2,
      column: body.indexOf("return") + 1,
    });
  }
  assertProjection(
    'action ping()\rpublic\nunaudited reason "health" { return true }',
  );
});

test("a copied CR and the first LF in a replacement stay on separate lines", () => {
  assertProjection('tenant Org\rrole Admin grants\n"read"\nconst ok = true');
});

test("lowering a CRLF policy preserves endings and copied source spans", () => {
  const source = read("examples/billing.policy", "utf8").replace(
    /\r?\n/g,
    "\r\n",
  );
  assertProjection(source);
});
test("mixed LF and CRLF policy preserves endings and copied source spans", () => {
  const lines = read("examples/billing.policy", "utf8").split(/\r?\n/);
  const source = lines
    .map(
      (line, index) =>
        line + (index < lines.length - 1 ? (index % 2 ? "\n" : "\r\n") : ""),
    )
    .join("");
  assert.match(source, /\r\n/);
  assert.match(source, /[^\r]\n/);
  assertProjection(source);
});
