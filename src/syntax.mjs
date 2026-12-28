import { ts } from "./typescript.cjs";

const K = ts.SyntaxKind;
const id = /^[A-Za-z_$][\w$]*$/;
const quote = /^"(?:[^"\\]|\\.)*"$/;
const labels = new Set(["public", "pii", "phi", "secret"]);

// A slash after one of these tokens starts a regexp literal. Check a closing
// brace separately because it can end either a block or an expression.
const expectsOperand =
  /^(?:=>|[=!]==?|[<>]=?|[-+*%&|^]=?|&&=?|\|\|=?|\?\??=?|[=!~([{,;:]|return|throw|case|typeof|in|instanceof|else|try|await)$/;
// A statement can start after a control-flow block, but a closing object
// or a Vibe match expression can be followed by division.
function endsControlBlock(tokens) {
  const pairs = { "}": "{", ")": "(" };
  let i = tokens.length - 1;
  for (const close of ["}", ")"]) {
    if (tokens[i]?.text !== close) return false;
    let depth = 1;
    while (--i >= 0) {
      if (tokens[i].text === close) depth++;
      if (tokens[i].text === pairs[close] && --depth === 0) break;
    }
    i--;
    if (close === "}" && tokens[i]?.text === "else") return true;
  }
  return ["if", "while", "for"].includes(tokens[i]?.text);
}
const templateOpen = [K.TemplateHead, K.TemplateMiddle];
function startsRegexp(tokens) {
  const last = tokens.at(-1),
    before = tokens.at(-2)?.text;
  if (!last) return true;
  if (last.text === "}") return endsControlBlock(tokens);
  if (before === "." || before === "?.") return false;
  return templateOpen.includes(last.kind) || expectsOperand.test(last.text);
}

// Rescan templates and regexp literals so braces inside either cannot terminate a body.
export function tokenize(source) {
  const scan = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    source,
  );
  const tokens = [],
    templates = [];
  let depth = 0;
  for (let kind = scan.scan(); kind !== K.EndOfFileToken; kind = scan.scan()) {
    if (
      (kind === K.SlashToken || kind === K.SlashEqualsToken) &&
      startsRegexp(tokens)
    )
      kind = scan.reScanSlashToken();
    if (kind === K.CloseBraceToken && templates.at(-1) === depth) {
      kind = scan.reScanTemplateToken(false);
      if (kind === K.TemplateTail) templates.pop();
    } else if (kind === K.TemplateHead) templates.push(depth);
    else if (kind === K.OpenBraceToken) depth++;
    else if (kind === K.CloseBraceToken) depth--;
    tokens.push({
      kind,
      text: scan.getTokenText(),
      start: scan.getTokenPos(),
      end: scan.getTextPos(),
      template: templates.length > 0,
    });
  }
  return tokens;
}

export function parse(input) {
  const { source } = input,
    tokens = tokenize(source);
  // Only source coordinates are needed here. Avoid parsing the entire policy
  // as TypeScript before analyzing the individual action bodies.
  const starts = ts.computeLineStarts(source);
  const loc = (pos) => {
    const { line, character } = ts.computeLineAndCharacterOfPosition(
      starts,
      Math.min(pos, source.length),
    );
    return { line: line + 1, column: character + 1 };
  };
  const diagnostics = [];
  const report = (pos, code, message) =>
    diagnostics.push({ ...loc(pos), code, message });
  const forms = [],
    pairs = new Map(),
    stack = [];
  for (const [i, t] of tokens.entries()) {
    if (t.template) continue;
    if (["{", "(", "["].includes(t.text)) stack.push(i);
    if (["}", ")", "]"].includes(t.text) && stack.length)
      pairs.set(stack.pop(), i);
  }
  let i = 0;
  const peek = () => tokens[i]?.text;
  const take = () => tokens[i++];
  const bad = (message) => {
    throw {
      policySyntax: true,
      pos: tokens[i]?.start ?? source.length,
      message,
    };
  };
  const expect = (s) => {
    if (peek() !== s) bad("Expected " + s);
    return take();
  };
  const ident = () => {
    if (!id.test(peek() ?? "")) bad("Expected an identifier");
    return take();
  };
  const string = () => {
    if (!quote.test(peek() ?? "")) bad("Expected a double-quoted string");
    try {
      return JSON.parse(take().text);
    } catch {
      bad("Invalid string literal");
    }
  };
  const label = () => {
    expect("@");
    const t = ident();
    if (!labels.has(t.text)) bad("Unknown classification " + t.text);
    return t.text;
  };
  const list = (read) => {
    const values = [read()];
    while (peek() === ",") {
      take();
      values.push(read());
    }
    return values;
  };
  const keywords = ["tenant", "role", "entity", "sink", "redact", "action"];
  const scalars = new Set(["string", "number", "bigint", "boolean"]),
    scalarBrands = new Set();
  let previousEnd = -1;
  while (i < tokens.length) {
    const first = tokens[i],
      line = loc(first.start).line;
    // Policy forms occupy module declaration positions; skip nested Vibe syntax in one step.
    if (pairs.has(i)) {
      i = pairs.get(i) + 1;
      continue;
    }
    if (
      first.text === "brand" &&
      id.test(tokens[i + 1]?.text ?? "") &&
      tokens[i + 2]?.text === "=" &&
      (scalars.has(tokens[i + 3]?.text) ||
        scalarBrands.has(tokens[i + 3]?.text))
    )
      scalarBrands.add(tokens[i + 1].text);
    let h = i;
    if (tokens[h]?.text === "export") h++;
    const global = tokens[h]?.text === "global";
    if (global) h++;
    const k = tokens[h],
      nameToken = tokens[h + 1];
    if (
      !k ||
      !keywords.includes(k.text) ||
      !nameToken ||
      !id.test(nameToken.text) ||
      (global && k.text !== "entity") ||
      loc(nameToken.start).line !== line ||
      (i &&
        loc(tokens[i - 1].end).line === line &&
        ![";", "}"].includes(tokens[i - 1].text) &&
        previousEnd !== i)
    ) {
      i++;
      continue;
    }
    i = h + 2;
    const form = {
      kind: k.text,
      name: nameToken.text,
      nameToken,
      start: first.start,
      line,
    };
    try {
      switch (form.kind) {
        case "tenant":
          break;
        case "role":
          form.parents = [];
          form.grants = [];
          if (peek() === "inherits") {
            take();
            form.parents = list(() => ident().text);
          }
          if (peek() === "grants") {
            take();
            form.grants = list(string);
          }
          break;
        case "sink":
          while (peek() === ".") {
            take();
            form.name += "." + ident().text;
          }
          form.mode = peek();
          if (!["allows", "rejects"].includes(form.mode))
            bad("Expected allows or rejects");
          take();
          form.labels = list(label);
          break;
        case "redact":
          expect("(");
          form.arg = ident().text;
          expect(":");
          form.label = label();
          expect("string");
          expect(")");
          expect(":");
          expect("string");
          break;
        case "entity": {
          form.scoped = !global;
          if (!global) {
            expect("scoped");
            expect("by");
            expect("tenant");
          }
          form.open = expect("{");
          form.fields = [];
          while (peek() && peek() !== "}") {
            const start = tokens[i].start,
              classification = peek() === "@" ? label() : "public";
            const field = ident();
            expect(":");
            const type = ident();
            form.fields.push({
              name: field.text,
              type: type.text,
              classification,
              start,
              field,
              typeToken: type,
            });
            if (peek() === ";") take();
          }
          form.close = expect("}");
          break;
        }
        case "action": {
          form.params = [];
          form.paramStart = expect("(").start;
          if (peek() !== ")")
            form.params = list(() => {
              const name = ident();
              expect(":");
              const type = ident();
              return { name: name.text, type: type.text, pos: type.start };
            });
          form.paramEnd = expect(")").end;
          form.auth = undefined;
          form.event = undefined;
          form.after = false;
          while (peek() && peek() !== "{") {
            const clause = take();
            if (clause.text === "public" || clause.text === "requires") {
              if (form.auth !== undefined)
                bad("Duplicate authorization clause");
              form.auth = null;
              if (clause.text === "requires") {
                expect("role");
                form.auth = string();
              }
            } else if (
              clause.text === "audited" ||
              clause.text === "unaudited"
            ) {
              if (form.event !== undefined) bad("Duplicate audit clause");
              if (clause.text === "audited") {
                expect("as");
                form.event = string();
                if (!/^[A-Za-z][\w.-]{0,95}$/.test(form.event))
                  bad("Expected a static audit event identifier");
                if (peek() === "before") {
                  take();
                  if (peek() === "and") {
                    take();
                    expect("after");
                    form.after = true;
                  }
                }
              } else {
                expect("reason");
                form.reason = string();
                if (!form.reason.trim())
                  bad("Give a nonempty audit exception reason");
                form.event = null;
              }
            } else bad("Unknown action clause " + clause.text);
          }
          const close = pairs.get(i);
          form.open = expect("{");
          if (close === undefined) bad("Unclosed action body");
          i = close;
          form.close = expect("}");
          break;
        }
      }
      if (peek() === ";") take();
      if (
        tokens[i] &&
        loc(tokens[i - 1].end).line === loc(tokens[i].start).line &&
        !["entity", "action"].includes(form.kind)
      )
        bad("Unexpected text after " + form.kind);
      form.end = tokens[i - 1].end;
      forms.push(form);
      previousEnd = i;
    } catch (e) {
      if (!e.policySyntax) throw e;
      report(e.pos, "PV0001", e.message);
      break;
    }
  }
  return { source, forms, diagnostics, loc, report, scalarBrands };
}
