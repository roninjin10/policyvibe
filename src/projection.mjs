import { ts } from "./typescript.cjs";
import { tokenize } from "./syntax.mjs";

// A handler extends as far right as its expression does. The projected || binds
// tighter than ?:, so include the enclosing operators that continue the handler.
function recoveryScopes(file, bindings) {
  const scopes = [];
  function visit(n) {
    const name =
      ts.isBinaryExpression(n) && bindings.get(n.operatorToken.getStart(file));
    if (name) {
      let whole = n;
      while (
        (ts.isBinaryExpression(whole.parent) &&
          whole.parent.operatorToken.kind !== ts.SyntaxKind.CommaToken) ||
        (ts.isConditionalExpression(whole.parent) &&
          whole.parent.whenTrue !== whole)
      )
        whole = whole.parent;
      scopes.push({ name, start: n.operatorToken.end, end: whole.end });
    }
    n.forEachChild(visit);
  }
  if (bindings.size) visit(file);
  return scopes;
}

// Only the analyzer sees this view. Vibe consumes the original expression verbatim.
// Replacements retain UTF-16 offsets and all line endings.
export function bodyView(body) {
  const chars = body.split(""),
    tokens = tokenize(body),
    pairs = new Map(),
    stack = [],
    catchBindings = new Map();
  const word = (i) => tokens[i]?.text;
  function blank(t) {
    for (let j = t.start; j < t.end; j++)
      if (chars[j] !== "\n" && chars[j] !== "\r") chars[j] = " ";
  }
  function replace(t, value) {
    blank(t);
    chars[t.start] = value;
  }
  for (const [i, t] of tokens.entries()) {
    if (t.template) continue;
    if (["(", "[", "{"].includes(t.text)) stack.push(i);
    if ([")", "]", "}"].includes(t.text) && stack.length)
      pairs.set(stack.pop(), i);
  }
  for (const [i, t] of tokens.entries()) {
    if (t.text === "try" && word(i + 1) !== "{" && word(i - 1) !== ".")
      blank(t);
    if (t.text === "catch" && word(i - 1) !== "." && word(i + 1) === "(") {
      const end = pairs.get(i + 1);
      if (
        (end === i + 2 ||
          (end === i + 3 && tokens[i + 2].kind === ts.SyntaxKind.Identifier)) &&
        word(end + 1) === "=>" &&
        word(end + 2) !== "{"
      ) {
        // Success and recovery are alternate values. The handler's error data
        // is opaque, since its schema can originate in a foreign service.
        if (end === i + 3) catchBindings.set(t.start, word(i + 2));
        blank(t);
        chars[t.start] = "|";
        chars[t.start + 1] = "|";
        for (let j = i + 1; j <= end + 1; j++) blank(tokens[j]);
      }
    }
    if (t.text !== "match" || word(i - 1) === "." || word(i + 1) !== "(")
      continue;
    const end = pairs.get(i + 1),
      open = end + 1,
      close = pairs.get(open);
    if (word(open) !== "{" || close === undefined) continue;
    // Literal alternatives introduce no bindings. Include the scrutinee and
    // all alternatives in a comma expression so their classifications join.
    const arms = [],
      separators = [];
    for (let j = open + 1; j < close; j++) {
      if (pairs.has(j)) {
        j = pairs.get(j);
        continue;
      }
      if (tokens[j].template) continue;
      if (word(j) === "when" || word(j) === "default") arms.push(j);
      if (word(j) === ";") separators.push(j);
    }
    const literal = (t) =>
      t &&
      [
        ts.SyntaxKind.StringLiteral,
        ts.SyntaxKind.NumericLiteral,
        ts.SyntaxKind.TrueKeyword,
        ts.SyntaxKind.FalseKeyword,
        ts.SyntaxKind.NullKeyword,
      ].includes(t.kind);
    if (
      !arms.length ||
      arms.some(
        (j, k) =>
          (k && word(j - 1) !== ";") ||
          (word(j) === "when"
            ? !literal(tokens[j + 1]) || word(j + 2) !== ":"
            : word(j + 1) !== ":"),
      )
    )
      continue;
    blank(t);
    replace(tokens[end], ",");
    blank(tokens[open]);
    replace(tokens[close], ")");
    for (const j of arms) {
      blank(tokens[j]);
      if (word(j) === "when") replace(tokens[j + 2], ",");
      else blank(tokens[j + 1]);
    }
    for (const j of separators) {
      if (j + 1 === close) blank(tokens[j]);
      else replace(tokens[j], ",");
    }
  }
  const file = ts.createSourceFile(
    "body.ts",
    chars.join(""),
    ts.ScriptTarget.Latest,
    true,
  );
  return { tokens, handlers: recoveryScopes(file, catchBindings), file };
}
