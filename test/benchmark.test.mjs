import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("benchmark verifies 2 examples and reports per-corpus latency", () => {
  const report = JSON.parse(
    execFileSync(process.execPath, ["bench/lower.mjs"], { encoding: "utf8" }),
  );
  assert.equal(report.benchmark, "policyvibe/lower");
  assert.equal(new Set(report.files).size, 2);
  assert.match(report.inputSha256, /^[0-9a-f]{64}$/);
  assert.equal(report.rejected, "test/fixtures/bad-pii-console-leak.policy");
  assert.ok(report.firstMs > 0);
  assert.equal(report.warmups, 15);
  const samples = report.samplesMs.toSorted((a, b) => a - b);
  assert.equal(samples.length, 31);
  assert.ok(samples.every((ms) => Number.isFinite(ms) && ms > 0));
  assert.equal(report.medianMs, samples[15]);
  assert.equal(report.p95Ms, samples[29]);
});

test("one pass checks the output digest and PV2001 at 6:19 without reporting a timing sample", () => {
  const result = JSON.parse(
    execFileSync(process.execPath, ["bench/lower.mjs", "--check"], {
      encoding: "utf8",
    }),
  );
  assert.equal(result.rejected, "test/fixtures/bad-pii-console-leak.policy");
  assert.match(result.outputSha256, /^[0-9a-f]{64}$/);
  assert.match(result.inputSha256, /^[0-9a-f]{64}$/);
  assert.equal("samplesMs" in result, false);
  assert.equal("firstMs" in result, false);
});
