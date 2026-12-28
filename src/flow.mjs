import { ts } from "./typescript.cjs";
import { bodyView } from "./projection.mjs";

const clean = { tags: [], fields: new Map() };
const classified = (tag) =>
  tag === "public" ? clean : { tags: [tag], fields: new Map() };
function record(fields) {
  return {
    tags: [...new Set([...fields.values()].flatMap((x) => x.tags))],
    fields,
  };
}
function union(...xs) {
  const values = xs.filter(Boolean);
  if (values.length === 1) return values[0];
  return {
    tags: [...new Set(values.flatMap((x) => x.tags))],
    fields: new Map(),
  };
}

const unwrap = (node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isSatisfiesExpression(node);
const primitives = new Set(["string", "number", "boolean", "bigint"]);
export function policyModel(ctx) {
  const { forms, report } = ctx;
  const of = (kind) => forms.filter((f) => f.kind === kind);
  const by = (kind) => new Map(of(kind).map((f) => [f.name, f]));
  const entities = by("entity"),
    roles = by("role"),
    redactors = by("redact"),
    sinks = by("sink");
  const ids = new Set(ctx.scalarBrands),
    names = new Set();
  for (const sink of sinks.values())
    if (
      /^(?:Console|console)\.(?:log|error|warn|debug|info|trace)$/.test(
        sink.name,
      )
    ) {
      const sensitive = ["pii", "phi", "secret"];
      if (
        sensitive.some((t) =>
          sink.mode === "allows"
            ? sink.labels.includes(t)
            : !sink.labels.includes(t),
        )
      )
        report(
          sink.start,
          "PV2001",
          "Console output must reject all classified values",
        );
    }
  const tenants = of("tenant"),
    values = new Set(ctx.scalarBrands),
    types = new Set([...ctx.scalarBrands, ...entities.keys()]);
  for (const f of forms) {
    if (names.has(f.name))
      report(f.start, "PV0002", "Duplicate policy declaration " + f.name);
    names.add(f.name);
    if (f.kind !== "tenant" && f.kind !== "sink") values.add(f.name);
  }
  function reserve(f, name, ...spaces) {
    if (spaces.some((space) => space.has(name))) {
      report(f.start, "PV0002", "Duplicate generated declaration " + name);
      return false;
    }
    for (const space of spaces) space.add(name);
    return true;
  }
  function reserveBrand(f, name) {
    if (reserve(f, name, types, values))
      reserve(f, "__pv" + name + "Schema", values);
  }
  if (forms.length) reserve(forms[0], "__pv", values);
  const role = of("role")[0];
  if (role)
    for (const name of ["PolicyRole", "PolicyPermission", "PolicyActor"])
      reserve(role, name, types);
  if (tenants.length > 1)
    report(
      tenants[1].start,
      "PV1004",
      "Declare one tenant boundary per module",
    );
  const tenant = tenants[0]?.name ?? "Tenant",
    boundary = tenants[0] ?? of("entity").find((e) => e.scoped);
  if (boundary) reserveBrand(boundary, tenant + "Id");
  ids.add(tenant + "Id");
  for (const e of entities.values()) {
    reserveBrand(e, e.name + "Id");
    reserve(e, e.name + "Classification", values);
    if (e.scoped) {
      reserve(e, e.name + "Store", types, values);
      reserve(e, "load" + e.name, values);
    }
    ids.add(e.name + "Id");
    const fields = new Set(["id", ...(e.scoped ? ["tenantId"] : [])]);
    for (const f of e.fields) {
      if (fields.has(f.name))
        report(f.start, "PV0002", "Duplicate or generated field " + f.name);
      if (["__proto__", "constructor", "prototype"].includes(f.name))
        report(f.start, "PV0002", "Reserved field name");
      if (
        !["string", "boolean", "number"].includes(f.type) &&
        f.classification !== "public"
      )
        report(
          f.start,
          "PV0001",
          "Classified fields accept string, number or boolean",
        );
      if (entities.has(f.type))
        report(
          f.start,
          "PV1004",
          "Pass entity references as branded IDs and load each record in scope",
        );
      fields.add(f.name);
    }
    e.shape = record(
      new Map([
        ["id", clean],
        ["tenantId", clean],
        ...e.fields.map((f) => [f.name, classified(f.classification)]),
      ]),
    );
  }
  const ancestors = new Map();
  function expand(name, path) {
    if (ancestors.has(name)) return ancestors.get(name);
    const r = roles.get(name);
    if (!r) return new Set();
    if (path.includes(name)) {
      report(r.start, "PV1003", "Role inheritance cycle at " + name);
      return new Set();
    }
    for (const grant of r.grants)
      if (!grant.trim() || roles.has(grant))
        report(
          r.start,
          "PV1003",
          "Give capabilities distinct, nonempty names outside the role namespace",
        );
    const found = new Set([name, ...r.grants]);
    for (const p of r.parents) {
      if (!roles.has(p)) report(r.start, "PV1003", "Unknown parent role " + p);
      for (const v of expand(p, [...path, name])) found.add(v);
    }
    ancestors.set(name, found);
    return found;
  }
  for (const r of roles.values()) expand(r.name, []);
  for (const a of of("action")) {
    if (a.auth === undefined)
      report(a.start, "PV1001", "Declare requires role or public");
    if (a.event === undefined)
      report(a.start, "PV1002", "Declare audited as or unaudited reason");
    a.accepted =
      a.auth == null
        ? null
        : [...roles.keys()].filter((r) => ancestors.get(r).has(a.auth));
    if (a.auth != null && !a.accepted.length)
      report(a.start, "PV1003", "Unknown role or capability " + a.auth);
    for (const p of a.params) {
      if (!primitives.has(p.type) && !ids.has(p.type) && !entities.has(p.type))
        report(
          p.pos,
          "PV1004",
          "Use a local entity, generated ID or primitive so tenant ownership can be verified",
        );
    }
  }
  return { entities, roles, redactors, sinks, tenant, ancestors };
}

// Analyze explicit data flow on a position-preserving TS view of the body.
// Bindings containing policy data are immutable. Unknown calls are output boundaries.
export function checkBody(ctx, model, a) {
  const { entities, redactors, sinks } = model;
  a.scopedLoads = [];
  const classifiedNames = new Map();
  for (const e of entities.values())
    for (const f of e.fields)
      if (f.classification !== "public")
        classifiedNames.set(
          f.name,
          union(classifiedNames.get(f.name), classified(f.classification)),
        );
  function select(value, name) {
    return value.fields.get(name) ?? union(value, classifiedNames.get(name));
  }
  const offset = a.open.end,
    body = ctx.source.slice(offset, a.close.start);
  const { tokens: toks, handlers, file } = bodyView(body);
  const env = new Map(
    a.params.map((p) => [p.name, entities.get(p.type)?.shape ?? clean]),
  );
  const opaque = { tags: ["pii", "phi", "secret"], fields: new Map() };
  const seen = new Set(),
    stores = new Set(),
    loaders = new Map();
  for (const e of entities.values())
    if (e.scoped) {
      stores.add(e.name + "Store");
      loaders.set("load" + e.name, e);
    }
  function fail(node, code, msg) {
    const pos = offset + node.getStart(file);
    if (!seen.has(pos + code)) {
      ctx.report(pos, code, msg);
      seen.add(pos + code);
    }
  }
  for (const [i, t] of toks.entries())
    if (loaders.has(t.text) && toks[i + 1]?.text !== "(")
      ctx.report(
        offset + t.start,
        "PV1004",
        "Call " +
          t.text +
          " directly so tenant and field provenance remain visible",
      );
  for (const t of toks)
    if (stores.has(t.text))
      ctx.report(
        offset + t.start,
        "PV1004",
        "Use the tenant-checked loader instead of accessing " + t.text,
      );
  if (file.parseDiagnostics.length) {
    // Foreign Vibe expression forms can pass directly to vibe when they have no policy inputs.
    if (
      a.params.some((p) => entities.has(p.type)) ||
      toks.some(
        (t) =>
          loaders.has(t.text) ||
          stores.has(t.text) ||
          classifiedNames.has(t.text),
      )
    ) {
      const d = file.parseDiagnostics[0];
      ctx.report(
        offset + d.start,
        "PV2003",
        "Cannot prove classified flows in this expression. Move pure computation into a Vibe helper and pass public fields.",
      );
    }
    return;
  }
  const reserved = new Set([
    ...redactors.keys(),
    ...loaders.keys(),
    ...Array.from(sinks.keys(), (x) => x.split(".")[0]),
  ]);
  function bind(name, value, scope) {
    if (ts.isIdentifier(name)) {
      if (reserved.has(name.text))
        fail(
          name,
          "PV2003",
          "A local binding cannot shadow a policy declaration",
        );
      scope.set(name.text, value);
    } else
      for (const e of name.elements)
        if (ts.isBindingElement(e)) {
          const key = e.propertyName ?? e.name;
          // Array elements are positional, so their local names are not keys.
          const v =
            e.dotDotDotToken ||
            ts.isArrayBindingPattern(name) ||
            ts.isComputedPropertyName(key)
              ? value
              : select(value, key.text);
          bind(
            e.name,
            e.initializer ? union(v, expr(e.initializer, scope)) : v,
            scope,
          );
        }
  }
  for (const p of a.params)
    if (reserved.has(p.name))
      ctx.report(
        p.pos,
        "PV2003",
        "An action parameter cannot shadow a policy declaration",
      );
  function path(n) {
    if (ts.isIdentifier(n)) return n.text;
    if (ts.isPropertyAccessExpression(n))
      return path(n.expression) + "." + n.name.text;
    if (
      ts.isElementAccessExpression(n) &&
      ts.isStringLiteral(n.argumentExpression)
    )
      return path(n.expression) + "." + n.argumentExpression.text;
    return "";
  }
  function spill(node, value, where, secretReturn = false) {
    if (value.tags.length)
      fail(
        node,
        secretReturn && value.tags.includes("secret") ? "PV2002" : "PV2001",
        value.tags.map((s) => "@" + s).join(", ") +
          " would reach " +
          where +
          ". Select public fields or apply a declared redactor.",
      );
  }
  function children(n, scope, pc) {
    const xs = [];
    n.forEachChild((child) => {
      xs.push(expr(child, scope, pc));
    });
    return union(...xs);
  }
  function lookup(n, scope) {
    const pos = n.getStart(file);
    const recovered = handlers.some(
      (h) => h.name === n.text && pos >= h.start && pos < h.end,
    );
    return recovered ? opaque : (scope.get(n.text) ?? clean);
  }
  function expr(n, scope, pc = clean) {
    if (!n) return clean;
    if (ts.isIdentifier(n)) return lookup(n, scope);
    if (unwrap(n)) return expr(n.expression, scope, pc);
    if (ts.isPropertyAccessExpression(n))
      return select(expr(n.expression, scope, pc), n.name.text);
    if (ts.isElementAccessExpression(n)) {
      const obj = expr(n.expression, scope, pc),
        key = n.argumentExpression;
      return ts.isStringLiteralLike(key)
        ? select(obj, key.text)
        : union(obj, expr(key, scope, pc));
    }
    if (ts.isObjectLiteralExpression(n)) {
      const fields = new Map(),
        extra = [];
      for (const p of n.properties) {
        if (ts.isShorthandPropertyAssignment(p))
          fields.set(p.name.text, expr(p.name, scope, pc));
        else if (
          ts.isPropertyAssignment(p) &&
          !ts.isComputedPropertyName(p.name)
        )
          fields.set(p.name.text, expr(p.initializer, scope, pc));
        else extra.push(children(p, scope, pc));
      }
      const shape = record(fields);
      return extra.length ? union(shape, ...extra) : shape;
    }
    if (ts.isTaggedTemplateExpression(n)) {
      const v = expr(n.template, scope, pc);
      spill(n.template, v, "a tagged template call");
      return union(v, expr(n.tag, scope, pc));
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const name = path(n.expression),
        args = n.arguments ?? [],
        values = args.map((v) => expr(v, scope, pc));
      const combined = union(...values),
        target = expr(n.expression, scope, pc);
      if (loaders.has(name)) {
        a.scopedLoads.push({
          entity: loaders.get(name).name,
          ...ctx.loc(offset + n.getStart(file)),
        });
        if (args.length !== 1)
          fail(
            n,
            "PV1004",
            "The loader takes only the record ID. Identity supplies the tenant.",
          );
        spill(n, combined, "a repository lookup");
        return loaders.get(name).shape;
      }
      if (redactors.has(name)) {
        const expected = redactors.get(name).label;
        if (combined.tags.some((t) => t !== expected))
          fail(n, "PV2001", "Redactor accepts only @" + expected);
        return clean;
      }
      const sink = sinks.get(name);
      for (let i = 0; i < args.length; i++) {
        const v = values[i];
        const tags = v.tags.filter(
          (t) =>
            !sink ||
            (sink.mode === "allows"
              ? !sink.labels.includes(t)
              : sink.labels.includes(t)),
        );
        spill(args[i], { tags }, name || "an unclassified callee");
      }
      if (!sink) spill(n, target, "an unclassified method");
      spill(n, pc, "a conditional side effect");
      return union(combined, target);
    }
    if (ts.isConditionalExpression(n)) {
      const guard = union(pc, expr(n.condition, scope, pc));
      return union(
        guard,
        expr(n.whenTrue, scope, guard),
        expr(n.whenFalse, scope, guard),
      );
    }
    if (
      ts.isBinaryExpression(n) &&
      [
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(n.operatorToken.kind)
    ) {
      const left = expr(n.left, scope, pc);
      return union(left, expr(n.right, scope, union(pc, left)));
    }
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const v = union(expr(n.right, scope, pc), pc);
      spill(n.right, v, "mutable state");
      if (!ts.isIdentifier(n.left))
        spill(n.left, expr(n.left.expression, scope, pc), "a mutation");
      return v;
    }
    if (ts.isFunctionLike(n) || ts.isClassExpression(n)) {
      const captures = children(n, scope, pc);
      spill(n, captures, "a closure");
      return captures;
    }
    return children(n, scope, pc);
  }
  function walk(n, scope, pc) {
    if (ts.isBlock(n)) {
      const nested = new Map(scope);
      for (const st of n.statements) walk(st, nested, pc);
      return;
    }
    if (ts.isVariableStatement(n)) {
      for (const d of n.declarationList.declarations) {
        const v = expr(d.initializer, scope, pc);
        if (!(n.declarationList.flags & ts.NodeFlags.Const))
          spill(d.name, v, "a mutable binding");
        bind(d.name, v, scope);
      }
      return;
    }
    if (ts.isReturnStatement(n) || ts.isThrowStatement(n)) {
      spill(
        n.expression ?? n,
        union(expr(n.expression, scope, pc), pc),
        ts.isReturnStatement(n) ? "the action response" : "the error channel",
        ts.isReturnStatement(n),
      );
      return;
    }
    if (ts.isIfStatement(n)) {
      const guard = union(pc, expr(n.expression, scope, pc));
      walk(n.thenStatement, new Map(scope), guard);
      if (n.elseStatement) walk(n.elseStatement, new Map(scope), guard);
      return;
    }
    if (ts.isForStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) {
      const inner = new Map(scope);
      if (ts.isForStatement(n) && n.initializer) {
        if (ts.isVariableDeclarationList(n.initializer))
          for (const d of n.initializer.declarations) {
            const v = expr(d.initializer, inner, pc);
            spill(d.name, v, "a mutable loop binding");
            bind(d.name, v, inner);
          }
        else expr(n.initializer, inner, pc);
      }
      const guard = union(
        pc,
        expr(ts.isForStatement(n) ? n.condition : n.expression, inner, pc),
      );
      walk(n.statement, inner, guard);
      if (ts.isForStatement(n)) expr(n.incrementor, inner, guard);
      return;
    }
    if (ts.isForOfStatement(n) || ts.isForInStatement(n)) {
      const v = expr(n.expression, scope, pc),
        inner = new Map(scope);
      if (ts.isVariableDeclarationList(n.initializer))
        for (const d of n.initializer.declarations) bind(d.name, v, inner);
      else spill(n.initializer, v, "a mutable iteration binding");
      walk(n.statement, inner, union(v, pc));
      return;
    }
    if (ts.isExpressionStatement(n)) {
      expr(n.expression, scope, pc);
      return;
    }
    // Loops, switches, nested declarations and exception handlers are conservative
    // boundaries. Visit contained calls/returns; reject unresolved classified operands.
    const captured = children(n, scope, pc);
    spill(n, captured, "control flow with unresolved classification");
  }
  for (const st of file.statements) walk(st, env, clean);
}
