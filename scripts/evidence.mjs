import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { lower } from "policyvibe/lower";
import { hasDiagnostic } from "../bin/policyvibe.mjs";

const root = "docs/evidence",
  files = ["examples/billing.policy", "examples/healthcare.policy"];
mkdirSync(root, { recursive: true });
const facts = [];
function run(args, status = 0) {
  const command = [process.execPath, ...args],
    start = performance.now();
  const result = spawnSync(command[0], command.slice(1), { encoding: "utf8" });
  const output = (result.stdout + result.stderr).trimEnd();
  if (result.status !== status)
    throw Error(
      command.slice(1).join(" ") + " returned " + result.status + "\n" + output,
    );
  facts.push({
    cmd: "node " + args.join(" "),
    exit: status,
    milliseconds: Math.round(performance.now() - start),
  });
  return (
    "$ node " + args.join(" ") + "\n" + output + "\n[exit " + status + "]\n"
  );
}
const cli = ["bin/policyvibe.mjs"];
const good =
  run([...cli, "check", ...files]) + run([...cli, "build", ...files]);
write(root + "/positive.log", good);
const cases = JSON.parse(read("test/rejections.json", "utf8"));
let bad = "";
for (const [name, { code, line, column }] of Object.entries(cases)) {
  const file = "test/fixtures/bad-" + name + ".policy",
    log = run([...cli, "check", file], 1);
  if (!hasDiagnostic(log, file, { code, line, column })) throw Error(log);
  bad += log + "\n";
}
write(root + "/rejections.log", bad);
run([...cli, "audit-matrix", "--out-dir", root, ...files]);
write(
  root + "/tests.log",
  run([
    "--test",
    "--test-reporter=spec",
    ...["compiler", "consumer", "runtime"].map(
      (s) => "test/" + s + ".test.mjs",
    ),
  ]),
);
write(root + "/package.log", run(["scripts/package-smoke.mjs"]));
const fixture = {
  fileName: "examples/billing.policy",
  source: read(files[0], "utf8"),
};
const negative = {
  fileName: "test/fixtures/bad-pii-template-leak.policy",
  source: read("test/fixtures/bad-pii-template-leak.policy", "utf8"),
};
function measure(input, code) {
  const durations = [];
  for (let i = 0; i < 120; i++) {
    const start = performance.now(),
      result = lower(input),
      ms = performance.now() - start;
    if (
      code
        ? !result.diagnostics.some((x) => x.code === code)
        : result.diagnostics.length
    )
      throw Error("Unexpected benchmark outcome");
    if (i >= 20) durations.push(ms);
  }
  durations.sort((a, b) => a - b);
  return {
    samples: durations.length,
    p50Ms: +durations[49].toFixed(3),
    p95Ms: +durations[94].toFixed(3),
  };
}
const versions = Object.fromEntries(
  ["vibelang", "vibelang-runtime", "effect", "typescript"].map((name) => [
    name,
    JSON.parse(read("node_modules/" + name + "/package.json")).version,
  ]),
);
// An empty private cache distinguishes the first invocation from later fresh processes.
function processLatency() {
  const cache = mkdtempSync(join(tmpdir(), "policyvibe-bytecode-"));
  const elapsed = [];
  try {
    for (let i = 0; i < 8; i++) {
      const start = performance.now();
      const r = spawnSync(
        process.execPath,
        ["bin/policyvibe.mjs", "check", negative.fileName],
        {
          encoding: "utf8",
          env: { ...process.env, NODE_COMPILE_CACHE: cache },
        },
      );
      if (r.status !== 1 || !r.stderr.includes("PV2001")) throw Error(r.stderr);
      elapsed.push(Math.round(performance.now() - start));
    }
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
  const [first, ...repeat] = elapsed;
  return {
    firstMs: first,
    repeatMs: repeat,
    repeatMedianMs: [...repeat].sort((a, b) => a - b)[3],
  };
}
const metrics = {
  cliStartup: processLatency(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  versions,
  warmLower: {
    billing: measure(fixture),
    templateRejection: measure(negative, "PV2001"),
  },
  commands: facts,
};
const corpus = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  ...["src", "bin", "test", "examples", "scripts"].flatMap((dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.parentPath + "/" + e.name),
  ),
].sort();
const digest = createHash("sha256");
for (const path of corpus)
  digest.update(path).update("\0").update(read(path)).update("\0");
metrics.inputsSha256 = digest.digest("hex");
metrics.recordedAt = new Date().toISOString();
metrics.host =
  process.env.POLICYVIBE_EVIDENCE_HOST ??
  (process.env.GITHUB_ACTIONS === "true"
    ? "GitHub Actions"
    : "command-line run");
write(root + "/measurements.json", JSON.stringify(metrics, null, 2) + "\n");
console.log(
  "Recorded",
  facts.length,
  "commands and two 100-sample warm measurements in",
  root,
);

const matrix = JSON.parse(read(root + "/matrix.json")).modules;
const entityCount = matrix.reduce((n, m) => n + m.entities.length, 0),
  actionCount = matrix.reduce((n, m) => n + m.actions.length, 0);
const tests = read(root + "/tests.log", "utf8").match(
  /(?:ℹ|#) pass (\d+)/,
)?.[1];
if (!tests) throw Error("Missing real test count");
const sample = metrics.warmLower.templateRejection;
write(
  root + "/README.md",
  [
    "# Security verification report",
    "Captured on " +
      metrics.host +
      " at " +
      metrics.recordedAt +
      " with Node " +
      metrics.node +
      " on " +
      metrics.platform +
      "/" +
      metrics.arch +
      ". The programs used vibelang and vibelang-runtime " +
      versions.vibelang +
      ", Effect " +
      versions.effect +
      " and stock TypeScript " +
      versions.typescript +
      ".",
    "## Results",
    "| Check | Observed result | Evidence |\n| --- | --- | --- |\n" +
      "| Positive compilation | Both domain examples passed native no-emit checking and produced JS and declarations. | [CLI log](positive.log) |\n" +
      "| Policy and type rejections | All " +
      Object.keys(cases).length +
      " negative fixtures exited 1 at their expected code, line and column. | [Rejection transcript](rejections.log) |\n" +
      "| Executable contracts | " +
      tests +
      " tests passed, including tenant isolation, inherited permissions, PHI and PII handling, audit failure ordering, source mapping and TypeScript consumption. | [Test transcript](tests.log) |\n" +
      "| Packaged consumer | A clean app installed the tarball, used its CLI, checked its TypeScript import and ran a redacted receipt. | [Installation transcript](package.log) |\n" +
      "| Inventory | " +
      entityCount +
      " entities and " +
      actionCount +
      " actions across billing and healthcare. | [Markdown](matrix.md) · [JSON](matrix.json) |",
    "## Diagnostic latency",
    "The warm, synchronous lowerer rejected a classified template interpolation in " +
      sample.p50Ms +
      " ms at p50 and " +
      sample.p95Ms +
      " ms at p95 over 100 samples after 20 warmups. With an empty Node bytecode cache, the first CLI rejection took " +
      metrics.cliStartup.firstMs +
      " ms. Seven subsequent fresh Node processes had a median of " +
      metrics.cliStartup.repeatMedianMs +
      " ms. The full native check of both positive modules took " +
      metrics.commands[0].milliseconds +
      " ms. These measurements have different scopes. [Per-command measurements and input digest](measurements.json)",
    "## Audit interpretation",
    "The runtime tests use injected payment, pharmacy, repository, vault and audit services so they can observe ordering and force failures. They verify that a denied request records a scrubbed reason, a failed intent blocks a refund and a failed completion returns a typed audit error after the side effect. A correlation ID links the before and after entries.",
    "The matrix inventories source declarations and checked loads. It provides engineering evidence for review. Deployment identity, database filtering, audit durability, encryption and legal compliance depend on the host and its operating controls. [Assurance boundary](../language.md#assurance-boundary)",
    "Run `npm ci && npm run evidence` in a clean checkout to reproduce the report. CI compares both generated matrix files to the checked-in versions and uploads a fresh evidence bundle.",
  ].join("\n\n") + "\n",
);
