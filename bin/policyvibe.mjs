#!/usr/bin/env node
import { execFile } from "node:child_process";
import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
  existsSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  copyFileSync,
} from "node:fs";
import { dirname, resolve, relative, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { decode, encode } from "@jridgewell/sourcemap-codec";
import { enableCompileCache } from "node:module";
import { markdown } from "./matrix.mjs";

const usage =
  "policyvibe lower|check|build|audit-matrix <file.policy ...>  |  policyvibe prompt";
const root = resolve(".policyvibe");
function composeMap(path, input, sourcePosition) {
  const m = JSON.parse(read(path, "utf8")),
    lines = decode(m.mappings);
  const index = m.sources.findIndex((s) => s.endsWith(".policy.vibe"));
  if (index < 0) return;
  for (const row of lines)
    for (const seg of row)
      if (seg.length >= 4 && seg[1] === index) {
        const pos = sourcePosition(input.segments, seg[2] + 1, seg[3] + 1);
        seg[2] = pos.line - 1;
        seg[3] = pos.column - 1;
      }
  m.sources[index] = relative(dirname(path), resolve(input.file));
  if (!m.sourcesContent) m.sourcesContent = m.sources.map(() => null);
  m.sourcesContent[index] = input.source;
  m.mappings = encode(lines);
  write(path, JSON.stringify(m));
}
export function hasDiagnostic(log, file, { line, column, code }) {
  const location = RegExp.escape(`${file}:${line}:${column}`);
  return new RegExp(
    `^${location}(?: - |: )(?:error )?${RegExp.escape(code)}(?=[: \\t]|$)`,
    "m",
  ).test(log);
}

export async function main([cmd, ...args], execute = execFile) {
  if (!cmd || ["-h", "--help", "help"].includes(cmd)) return console.log(usage);
  if (cmd === "prompt")
    return process.stdout.write(read(new URL("../SKILL.md", import.meta.url)));
  if (
    !["lower", "check", "build", "audit-matrix"].includes(cmd) ||
    !args.length
  )
    throw Error(usage);
  enableCompileCache();
  const { inspect, sourcePosition } = await import("../src/lower.mjs");
  let out = join(root, "audit");
  if (cmd === "audit-matrix" && args[0] === "--out-dir") {
    if (args.length < 3) throw Error(usage);
    out = resolve(args[1]);
    args = args.slice(2);
  }
  const inputs = [...new Set(args.map((f) => relative(".", resolve(f))))].map(
    (file) => {
      if (
        !file.endsWith(".policy") ||
        file.startsWith(".." + sep) ||
        file.startsWith(".policyvibe" + sep)
      )
        throw Error("Expected a .policy file within the project");
      const source = read(file, "utf8");
      return {
        file,
        source,
        temp: file + ".vibe",
        ...inspect({ fileName: file, source }),
      };
    },
  );
  const errors = inputs.flatMap((f) =>
    f.diagnostics.map(
      (d) =>
        f.file +
        ":" +
        d.line +
        ":" +
        d.column +
        " - " +
        d.code +
        " " +
        d.message,
    ),
  );
  if (errors.length) throw Error(errors.join("\n"));
  if (cmd === "lower") {
    for (const f of inputs) process.stdout.write(f.code);
    return;
  }
  if (cmd === "audit-matrix") {
    mkdirSync(out, { recursive: true });
    const modules = inputs.map((f) => f.matrix);
    write(
      join(out, "matrix.json"),
      JSON.stringify({ version: 1, modules }, null, 2) + "\n",
    );
    write(join(out, "matrix.md"), markdown(modules));
    console.log(
      relative(".", join(out, "matrix.json")),
      relative(".", join(out, "matrix.md")),
    );
    return;
  }
  let child, interrupted;
  const interrupt = (signal) => {
    interrupted = signal;
    child?.kill(signal);
  };
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "work-")),
    project = join(dir, "tsconfig.json"),
    created = [];
  let failed = false;
  process.on("SIGINT", interrupt).on("SIGTERM", interrupt);
  try {
    for (const f of inputs) {
      write(f.temp, f.code, { flag: "wx" });
      created.push(f.temp);
    }
    write(
      project,
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          strict: true,
          rootDir: resolve("."),
          outDir: join(root, "js"),
          sourceMap: true,
          declaration: true,
          declarationMap: true,
          noEmitOnError: true,
          allowArbitraryExtensions: true,
          rewriteRelativeImportExtensions: true,
          types: [],
          skipLibCheck: true,
        },
        vibe: { sidecarDir: join(dir, "types") },
        files: inputs.map((f) => resolve(f.temp)),
      }),
    );
    const compiler = join(
      dirname(fileURLToPath(import.meta.resolve("vibelang/package.json"))),
      "bin/vibelang",
    );
    const r = await new Promise((done, fail) => {
      child = execute(
        compiler,
        [
          "-p",
          project,
          "--pretty",
          "false",
          ...(cmd === "check" ? ["--noEmit"] : []),
        ],
        { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (!interrupted && error && typeof error.code === "string")
            return fail(error);
          done({ status: error ? 1 : 0, stdout, stderr });
        },
      );
    });
    if (interrupted) return;
    const logs = (r.stdout + r.stderr).replace(
      /([^\r\n]*?\.policy\.vibe)\((\d+),(\d+)\)/g,
      (all, name, l, c) => {
        const f = inputs.find((f) => resolve(name) === resolve(f.temp));
        if (!f) return all;
        const p = sourcePosition(f.segments, Number(l), Number(c));
        return f.file + ":" + p.line + ":" + p.column;
      },
    );
    if (r.status !== 0) throw Error(logs.trim() || "Vibe compiler failed");
    if (logs.trim()) process.stderr.write(logs);
    if (cmd === "build") {
      const sidecars = join(dir, "types");
      for (const path of existsSync(sidecars)
        ? readdirSync(sidecars, { recursive: true })
        : [])
        if (path.endsWith(".d.ts") || path.endsWith(".d.vibe.ts")) {
          const dest = join(root, "types", path);
          mkdirSync(dirname(dest), { recursive: true });
          copyFileSync(join(sidecars, path), dest);
        }
    }
    for (const f of inputs) {
      const js = join(root, "js", f.file + ".js");
      if (cmd === "build") {
        for (const p of [js + ".map", js.slice(0, -3) + ".d.ts.map"])
          if (existsSync(p)) composeMap(p, f, sourcePosition);
        console.log(relative(".", js));
      } else console.log("checked", f.file);
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    let cleanupError;
    for (const path of [...created, dir]) {
      try {
        rmSync(path, { recursive: path === dir, force: true });
      } catch (error) {
        cleanupError ??= error;
      }
    }
    process.off("SIGINT", interrupt).off("SIGTERM", interrupt);
    if (interrupted) {
      process.exitCode = 1;
      process.kill(process.pid, interrupted);
    } else if (!failed && cleanupError) throw cleanupError;
  }
}
if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
