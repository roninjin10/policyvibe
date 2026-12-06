const cell = (v) =>
  String(v ?? "—")
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\n", " ");
function table(headers, rows) {
  return [headers, headers.map(() => "---"), ...rows]
    .map((row) => "| " + row.map(cell).join(" | ") + " |")
    .join("\n");
}
export function markdown(modules) {
  const blocks = ["# PolicyVibe security matrix"];
  for (const m of modules) {
    blocks.push(
      "## " + cell(m.file),
      "Tenant identity uses `" + cell(m.tenant) + "Id`.",
    );
    blocks.push(
      "### Actions",
      table(
        [
          "Action",
          "Line",
          "Requires",
          "Accepted roles",
          "Tenant-checked parameters",
          "Scoped loads",
          "Audit event",
          "Phases / exception",
        ],
        m.actions.map((a) => [
          a.name,
          a.line,
          a.requires ?? "public",
          a.acceptedRoles?.join(", "),
          a.tenantParameters.join(", ") || "—",
          a.scopedLoads
            .map((r) => r.entity + " (L" + r.line + ")")
            .join(", ") || "—",
          a.auditEvent,
          a.exceptionReason ?? a.auditPhases.join(", "),
        ]),
      ),
    );
    blocks.push(
      "### Classified inventory",
      table(
        ["Entity", "Boundary", "Field", "Type", "Classification", "Line"],
        m.entities.flatMap((e) =>
          e.fields.map((f) => [
            e.name,
            e.boundary,
            f.name,
            f.type,
            "@" + f.classification,
            f.line ?? e.line,
          ]),
        ),
      ),
    );
    blocks.push(
      "### Roles",
      table(
        ["Role", "Parents", "Effective roles and capabilities"],
        m.roles.map((r) => [
          r.name,
          r.inherits.join(", "),
          r.effective.join(", "),
        ]),
      ),
    );
    blocks.push(
      "### Sinks",
      table(
        ["Sink", "Contract", "Classifications"],
        m.sinks.map((s) => [s.name, s.mode, s.labels.join(", ")]),
      ),
    );
    blocks.push(
      "### Redactors",
      table(
        ["Redactor", "Input", "Output", "Operation"],
        m.redactors.map((r) => [r.name, r.from, r.to, r.strategy]),
      ),
    );
  }
  return blocks.join("\n\n") + "\n";
}
