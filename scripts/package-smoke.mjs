import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  copyFileSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Install exactly the archive a downstream application would receive.
const tmp = mkdtempSync(join(tmpdir(), "policyvibe-package-"));
const run = (command, args, cwd) =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
try {
  const [pkg] = JSON.parse(
    run("npm", ["pack", "--json", "--pack-destination", tmp], process.cwd()),
  );
  const project = join(tmp, "app");
  mkdirSync(project);
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({ name: "downstream-app", private: true, type: "module" }),
  );
  run(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      join(tmp, pkg.filename),
    ],
    project,
  );
  copyFileSync("examples/billing.policy", join(project, "billing.policy"));
  const bin = join(project, "node_modules/.bin/policyvibe");
  const prompt = run(bin, ["prompt"], project);
  if (prompt !== readFileSync("SKILL.md", "utf8"))
    throw Error("Installed skill differs from the source");
  process.stdout.write(run(bin, ["check", "billing.policy"], project));
  process.stdout.write(run(bin, ["build", "billing.policy"], project));
  writeFileSync(
    join(project, "receipt.ts"),
    readFileSync("examples/saas-ts-consumer/receipt.ts", "utf8").replace(
      "../../.policyvibe/js/examples/billing.policy.js",
      "./.policyvibe/js/billing.policy.js",
    ),
  );
  run(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "receipt.ts",
    ],
    project,
  );
  writeFileSync(
    join(project, "main.mjs"),
    [
      'import {Effect} from "effect"',
      'import {receiptFromRequest} from "./receipt.ts"',
      "const audit=[]",
      'const receipt=await Effect.runPromise(receiptFromRequest({id:"i",tenantId:"t",amountCents:12,currency:"USD",customerEmail:"fixture@example.invalid",cardToken:"private"},{subject:"s",tenantId:"t",roles:["SupportRead"]},audit))',
      'if (receipt.recipient!=="[REDACTED]" || receipt.amountCents!==12 || audit.length!==1) throw Error("Unexpected receipt")',
      "console.log(JSON.stringify(receipt),audit[0].event)",
    ].join("\n"),
  );
  process.stdout.write(run(process.execPath, ["main.mjs"], project));
  console.log("Installed package verified:", pkg.filename);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
