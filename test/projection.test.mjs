import { test } from "node:test";
import assert from "node:assert/strict";
import { lower, sourcePosition } from "policyvibe/lower";
import { bodyView } from "../src/projection.mjs";
import { ts } from "../src/typescript.cjs";

// Replay one case with PROJECTION_SEED=<seed> node --test test/projection.test.mjs
const replay = process.env.PROJECTION_SEED;
const seeds = replay
  ? [Number(replay)]
  : Array.from({ length: 150 }, (_, i) => i + 1);

function eachSeed(generate, check) {
  for (const seed of seeds) {
    let state = seed;
    const random = (n) => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const sample = generate(random, (values) => values[random(values.length)]);
    try {
      check(sample);
    } catch (cause) {
      const input = JSON.stringify(sample.source);
      throw new Error(`PROJECTION_SEED=${seed} source=${input}`, { cause });
    }
  }
}

// Record the surviving identifiers and handler extents while writing the body.
function generateBody(random, pick) {
  const gaps = [
    " ",
    "\n",
    "\r\n\t",
    " /* 😀 catch (e) => } */ ",
    " // when 1: {\r\n",
  ];
  const names = [],
    handlers = [];
  let source = "",
    next = 0;
  const emit = (...tokens) => {
    for (const token of tokens) source += pick(gaps) + token;
    return source.length - tokens.at(-1).length;
  };
  const name = (text = "n" + next++) => names.push({ text, start: emit(text) });
  const literal = () => emit(pick(["1", '"};"', "true", "null"]));
  function group(open, close, depth) {
    emit(open);
    expression(depth);
    emit(close);
  }
  function atom(depth) {
    const kind = random(depth ? 7 : 2);
    if (kind === 0) name();
    else if (kind === 1) literal();
    else if (kind === 2) group(...pick(["()", "[]"]), depth - 1);
    else if (kind === 3) {
      emit("`{; when ${");
      name();
      emit("} catch (`");
    } else if (kind === 4) {
      name();
      emit(".");
      name(pick(["match", "catch", "try"]));
      group("(", ")", depth - 1);
    } else {
      emit("match");
      group("(", ")", depth - 1);
      emit("{");
      const last = random(3);
      for (let arm = 0; arm <= last; arm++) {
        if (arm) emit(";");
        if (arm === last) emit("default");
        else {
          emit("when");
          literal();
        }
        emit(":");
        expression(depth - 1);
      }
      if (random(2)) emit(";");
      emit("}");
    }
  }
  function expression(depth) {
    const kind = random(depth ? 4 : 1);
    if (kind === 3) {
      emit("try");
      name();
      group("(", ")", depth - 1);
      const start = emit("catch") + 2;
      const binding = random(4) ? "n" + next++ : null;
      emit("(", ...(binding ? [binding] : []), ")", "=>");
      expression(depth - 1);
      if (binding) handlers.push({ name: binding, start, end: source.length });
      return;
    }
    atom(depth);
    if (kind === 1) {
      emit(pick(["+", "*", "&&"]));
      atom(depth - 1);
    } else if (kind === 2) {
      group("?", ":", depth - 1);
      expression(depth - 1);
    }
  }
  for (let i = 0; i < 3; i++) {
    emit("const");
    name();
    emit("=");
    expression(3);
    emit(";");
  }
  return { source, names, handlers };
}

test("projected bodies parse with original offsets and exact handler extents", () => {
  const byStart = (a, b) => a.start - b.start;
  const lineShape = (text) => text.replace(/[^\r\n]/g, " ");
  eachSeed(generateBody, ({ source, names, handlers }) => {
    const view = bodyView(source),
      found = [];
    (function visit(node) {
      if (ts.isIdentifier(node))
        found.push({
          text: node.getText(view.file),
          start: node.getStart(view.file),
        });
      node.forEachChild(visit);
    })(view.file);
    assert.deepEqual(
      view.file.parseDiagnostics.map((d) => d.messageText),
      [],
    );
    assert.equal(lineShape(view.file.text), lineShape(source));
    assert.deepEqual(found, names);
    assert.deepEqual(view.handlers.sort(byStart), handlers.sort(byStart));
    // The result is ordinary TypeScript, so a second projection is the identity.
    assert.equal(bodyView(view.file.text).file.text, view.file.text);
  });
});

test("forms outside the projected subset stay verbatim", () => {
  for (const body of [
    "match(a)",
    "match (a) { other: 1 }",
    "match (a) { when b: 1; default: 2; }",
    "match (a) { when 1: 2, when 3: 4; }",
    "p() catch (e) => { return e }",
    "p() catch ({ message }) => message",
    "try { a() } catch (e) { b() }",
  ]) {
    const { file, handlers } = bodyView(body);
    assert.equal(file.text, body);
    assert.deepEqual(handlers, [], body);
  }
});

// Each marker first occurs in text that lowering copies. __pv is always generated.
function generatePolicy(random, pick) {
  const markers = [];
  const mark = () => {
    markers.push(`keep${markers.length}_`);
    return markers.at(-1);
  };
  const forms = [
    () => [`const ${mark()} = "😀"; const ${mark()} = 1`],
    (k) => [`/* 😀 ${mark()} */ role Role${k} grants "item${k}.read"`],
    (k) => [`redact mask${k}(value: @pii string): string // ${mark()}`],
    (k) => [`\tsink Vault${k}.write allows @pii /* ${mark()} */`],
    (k) => {
      const field = mark(),
        action = mark(),
        row = mark(),
        value = mark();
      return [
        `/* é */ entity Row${k} scoped by tenant {`,
        `  @pii ${mark()}: string; ${field}: string`,
        `} // ${mark()}`,
        `action ${action}(${row}: Row${k})`,
        `  public audited as "event${k}.done" { /* ${mark()} */`,
        `  const ${value} = ${row}["${field}"]`,
        `  return ${value} } // ${mark()}`,
      ];
    },
  ];
  const chosen = [
    ...Array.from({ length: 5 }, () => pick(forms)),
    forms.at(-1),
  ];
  const lines = chosen.flatMap((form, k) => form(k));
  return {
    source: lines.map((s) => s + pick(["\n", "\r\n"])).join(""),
    markers,
  };
}

test("copied characters map exactly and generated text maps to its line start", () => {
  const position = (text, offset) => {
    const lines = text.slice(0, offset).split("\n");
    return { line: lines.length, column: lines.at(-1).length + 1 };
  };
  eachSeed(generatePolicy, ({ source, markers }) => {
    const { code, segments, diagnostics } = lower({
      fileName: "generated.policy",
      source,
    });
    assert.deepEqual(diagnostics, []);
    const original = (offset) => {
      const { line, column } = position(code, offset);
      return { line, mapped: sourcePosition(segments, line, column) };
    };
    for (const marker of markers) {
      const from = source.indexOf(marker),
        to = code.indexOf(marker);
      assert.notEqual(to, -1, marker);
      for (let i = 0; i < marker.length; i++)
        assert.deepEqual(
          original(to + i).mapped,
          position(source, from + i),
          marker,
        );
    }
    for (const { index } of code.matchAll(/__pv|\r?\n/g)) {
      const { line, mapped } = original(index);
      assert.deepEqual(mapped, { line, column: 1 }, `lowered offset ${index}`);
    }
  });
});
