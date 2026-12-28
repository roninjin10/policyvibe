import { parse } from "./syntax.mjs";
import { policyModel, checkBody } from "./flow.mjs";

const lineBreak = /\r\n|[\r\n\u2028\u2029]/g;
const q = (value) =>
  JSON.stringify(value)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
const capitalize = (s) => s[0].toUpperCase() + s.slice(1);
function generate(ctx, model) {
  const { source, forms, loc } = ctx,
    edits = [];
  const replace = (start, end, text) => {
    const newlines = source.slice(start, end).match(lineBreak) ?? [];
    // Removing intervening syntax must not merge separate CR and LF lines.
    const prefix = newlines
      .map((e, i) => (e === "\n" && newlines[i - 1] === "\r" ? " \n" : e))
      .join("");
    edits.push({ start, end, text: prefix + text });
  };
  const tenantId = model.tenant + "Id";
  const brandDecl = (id, refined = false) =>
    "export brand " +
    id +
    " = string" +
    (refined ? ' where (s) => typeof s === "string" && s.length > 0' : "") +
    "; const __pv" +
    id +
    "Schema = Schema.declare((u: unknown): u is " +
    id +
    ' => typeof u === "string" && u.length > 0); ';
  if (forms.length) {
    const roles = [...model.roles.values()];
    const union = (values) =>
      Array.from(new Set(values), q).join(" | ") || "never";
    const roleTypes = roles.length
      ? "export type PolicyRole = " +
        union(roles.map((r) => r.name)) +
        "; export type PolicyPermission = " +
        union(roles.flatMap((r) => r.grants)) +
        '; export type PolicyActor = Omit<__pv.Actor, "roles"> & { readonly roles: readonly PolicyRole[] }; '
      : "";
    const implicit =
      !forms.some((f) => f.kind === "tenant") &&
      forms.some((f) => f.kind === "entity" && f.scoped);
    replace(
      forms[0].start,
      forms[0].start,
      'import * as __pv from "policyvibe/runtime"; ' +
        roleTypes +
        (implicit ? brandDecl(tenantId, true) : ""),
    );
  }
  for (const f of forms) {
    const n = f.name;
    switch (f.kind) {
      case "tenant":
        replace(f.start, f.end, brandDecl(n + "Id", true));
        break;
      case "role":
        replace(
          f.start,
          f.end,
          "export const " +
            n +
            " = " +
            q({
              name: n,
              inherits: f.parents,
              permissions: [...model.ancestors.get(n)].filter(
                (v) => !model.roles.has(v),
              ),
            }) +
            " as const;",
        );
        break;
      case "sink":
        replace(
          f.start,
          f.end,
          "/* sink " + n + " " + f.mode + " " + f.labels.join(", ") + " */",
        );
        break;
      case "redact":
        replace(
          f.start,
          f.end,
          "export function " +
            n +
            "(" +
            f.arg +
            ': __pv.Classified<string>): string { return "[REDACTED]" }',
        );
        break;
      case "entity": {
        const id = n + "Id",
          classPairs = new Map();
        for (const field of f.fields)
          if (field.classification !== "public") {
            const key = field.classification + capitalize(field.type);
            classPairs.set(key, field);
          }
        const aliases = [...classPairs]
          .map(([key, x]) => {
            const alias = "__pv" + n + key;
            return (
              "const " +
              alias +
              " = Schema.RedactedFromValue(Schema." +
              capitalize(x.type) +
              ", {label:" +
              q(x.classification) +
              "}); type " +
              alias +
              " = typeof " +
              alias +
              ".Type; "
            );
          })
          .join("");
        replace(
          f.start,
          f.open.end,
          brandDecl(id) +
            aliases +
            "export schema " +
            n +
            " { readonly id: __pv" +
            id +
            "Schema; " +
            (f.scoped ? "readonly tenantId: __pv" + tenantId + "Schema; " : ""),
        );
        for (const x of f.fields) {
          replace(x.start, x.field.start, "readonly ");
          if (x.classification !== "public")
            replace(
              x.typeToken.start,
              x.typeToken.end,
              "__pv" + n + x.classification + capitalize(x.type),
            );
        }
        const classes = Object.fromEntries([
          ["id", "public"],
          ...(f.scoped ? [["tenantId", "public"]] : []),
          ...f.fields.map((x) => [x.name, x.classification]),
        ]);
        const suffix =
          "; export const " +
          n +
          "Classification = Object.freeze(" +
          q(classes) +
          " as const); ";
        const repo = f.scoped
          ? "export service " +
            n +
            "Store: { readonly read: (tenant: string, id: " +
            id +
            ") => " +
            n +
            "!__pv.RecordUnavailable } {} export effect function load" +
            n +
            "(id: " +
            id +
            ") { const store = try " +
            n +
            "Store; return try __pv.scopedRead((tenant, id) => store.read(tenant, id), id) }"
          : "";
        replace(f.close.end, f.end, suffix + repo);
        break;
      }
      case "action": {
        replace(f.start, f.nameToken.start, "export effect function ");
        const entities = f.params.filter((p) => model.entities.has(p.type));
        const scope = entities
          .filter((p) => model.entities.get(p.type).scoped)
          .map((p) => p.name);
        const rows = "[" + scope.join(", ") + "]";
        const targets =
          "[" +
          entities
            .map((p) => "{entity:" + q(p.type) + ",row:" + p.name + "}")
            .join(",") +
          "]";
        const snapshots = entities
          .map((p) => p.name + " = {..." + p.name + "}; ")
          .join("");
        const needsIdentity =
          f.auth !== null || scope.length > 0 || f.scopedLoads.length > 0;
        const audit = { event: f.event, after: f.after };
        let call;
        if (f.event !== null)
          call = needsIdentity
            ? "__pv.guard(" +
              q({ ...audit, accepted: f.accepted }) +
              ", " +
              rows +
              ", " +
              targets +
              ", "
            : "__pv.guardPublic(" + q(audit) + ", " + targets + ", ";
        else if (needsIdentity)
          call = "__pv.guardUnaudited(" + q(f.accepted) + ", " + rows + ", ";
        replace(
          f.paramEnd,
          f.open.end,
          " { " + snapshots + (call ? "return try " + call + "effect {" : ""),
        );
        if (call) replace(f.close.start, f.close.end, "}) }");
        break;
      }
    }
  }
  let pos = 0,
    code = "",
    line = 1,
    col = 1;
  const segments = [];
  function append(text, copied) {
    // An edit boundary can bring two previously separate line breaks together.
    if (code.endsWith("\r") && text.startsWith("\n")) code += " ";
    const chunks = text.split(lineBreak);
    const start = copied === undefined ? null : loc(copied);
    for (let i = 0; i < chunks.length; i++) {
      if (i) {
        line++;
        col = 1;
      }
      const length = chunks[i].length;
      if (start && length)
        segments.push({
          lowered: { line, column: col, length },
          source: {
            line: start.line + i,
            column: i === 0 ? start.column : 1,
            length,
          },
        });
      col += length;
    }
    code += text;
  }
  for (const e of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
    append(source.slice(pos, e.start), pos);
    append(e.text);
    pos = e.end;
  }
  append(source.slice(pos), pos);
  return { code, segments };
}

export function inspect(input) {
  const ctx = parse(input),
    model = policyModel(ctx);
  for (const a of ctx.forms.filter((f) => f.kind === "action"))
    checkBody(ctx, model, a);
  const { diagnostics } = ctx;
  const output = diagnostics.length
    ? { code: "", segments: [] }
    : generate(ctx, model);
  const matrix = {
    file: input.fileName,
    tenant: model.tenant,
    roles: [],
    entities: [],
    actions: [],
    sinks: [],
    redactors: [],
  };
  for (const f of ctx.forms) {
    const at = { name: f.name, line: f.line };
    switch (f.kind) {
      case "role":
        matrix.roles.push({
          ...at,
          inherits: f.parents,
          grants: f.grants,
          effective: [...model.ancestors.get(f.name)],
        });
        break;
      case "entity":
        matrix.entities.push({
          ...at,
          boundary: f.scoped ? "tenant" : "global",
          fields: [
            {
              name: "id",
              type: f.name + "Id",
              classification: "public",
              generated: true,
            },
            ...(f.scoped
              ? [
                  {
                    name: "tenantId",
                    type: model.tenant + "Id",
                    classification: "public",
                    generated: true,
                  },
                ]
              : []),
            ...f.fields.map(({ name, type, classification, start }) => ({
              name,
              type,
              classification,
              line: ctx.loc(start).line,
            })),
          ],
        });
        break;
      case "action":
        matrix.actions.push({
          ...at,
          requires: f.auth,
          acceptedRoles: f.accepted,
          scopedLoads: f.scopedLoads,
          tenantParameters: f.params
            .filter((p) => model.entities.get(p.type)?.scoped)
            .map((p) => p.name),
          auditEvent: f.event,
          auditPhases: f.event
            ? f.after
              ? ["before", "after"]
              : ["before"]
            : [],
          exceptionReason: f.reason,
        });
        break;
      case "sink":
        matrix.sinks.push({ ...at, mode: f.mode, labels: f.labels });
        break;
      case "redact":
        matrix.redactors.push({
          ...at,
          from: f.label,
          to: "public",
          strategy: "constant mask",
        });
        break;
    }
  }
  return { ...output, diagnostics, matrix };
}
export function lower(input) {
  const { code, segments, diagnostics } = inspect(input);
  return { code, diagnostics, segments };
}
export function sourcePosition(segments, line, column) {
  const s = segments.find(
    (s) =>
      s.lowered.line === line &&
      column >= s.lowered.column &&
      column < s.lowered.column + s.lowered.length,
  );
  return s
    ? {
        line: s.source.line,
        column: s.source.column + column - s.lowered.column,
      }
    : { line, column: 1 };
}
