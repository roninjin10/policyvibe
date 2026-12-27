# Security verification report

Captured on Cloudflare Sandbox (4 vCPU) at 2026-12-27T07:44:35.490Z with Node v26.15.1 on linux/x64. The programs used vibelang and vibelang-runtime 0.0.16, Effect 4.2.1 and stock TypeScript 6.0.3.

## Results

| Check | Observed result | Evidence |
| --- | --- | --- |
| Positive compilation | Both domain examples passed native no-emit checking and produced JS and declarations. | [CLI log](positive.log) |
| Policy and type rejections | All 14 negative fixtures exited 1 at their expected code, line and column. | [Rejection transcript](rejections.log) |
| Executable contracts | 49 tests passed, including tenant isolation, inherited permissions, PHI and PII handling, audit failure ordering, source mapping and TypeScript consumption. | [Test transcript](tests.log) |
| Packaged consumer | A clean app installed the tarball, used its CLI, checked its TypeScript import and ran a redacted receipt. | [Installation transcript](package.log) |
| Inventory | 5 entities and 8 actions across billing and healthcare. | [Markdown](matrix.md) · [JSON](matrix.json) |

## Diagnostic latency

The warm, synchronous lowerer rejected a classified template interpolation in 0.621 ms at p50 and 1.007 ms at p95 over 100 samples after 20 warmups. With an empty Node bytecode cache, the first CLI rejection took 558 ms. Seven subsequent fresh Node processes had a median of 247 ms. The full native check of both positive modules took 1697 ms. These measurements have different scopes. [Per-command measurements and input digest](measurements.json)

## Audit interpretation

The runtime tests use injected payment, pharmacy, repository, vault and audit services so they can observe ordering and force failures. They verify that a denied request records a scrubbed reason, a failed intent blocks a refund and a failed completion returns a typed audit error after the side effect. A correlation ID links the before and after entries.

The matrix inventories source declarations and checked loads. It provides engineering evidence for review. Deployment identity, database filtering, audit durability, encryption and legal compliance depend on the host and its operating controls. [Assurance boundary](../language.md#assurance-boundary)

Run `npm ci && npm run evidence` in a clean checkout to reproduce the report. CI compares both generated matrix files to the checked-in versions and uploads a fresh evidence bundle.
