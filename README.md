# PolicyVibe

[![CI](https://github.com/roninjin10/policyvibe/actions/workflows/ci.yml/badge.svg)](https://github.com/roninjin10/policyvibe/actions/workflows/ci.yml)

PolicyVibe makes the tenant, permission, audit event and disclosure rules for a business operation visible in its source. A `.policy` module compiles line-for-line to VibeLang 0.0.16. Its actions are ordinary typed Effect functions that a TypeScript application can import.

```typescript
role SupportRead grants "receipt.read"

entity Invoice scoped by tenant {
  @public amountCents: number
  @pii customerEmail: string
  @secret cardToken: string
}
redact maskEmail(email: @pii string): string

action exportReceipt(invoice: Invoice) requires role "SupportRead" audited as "invoice.receipt" {
  const { customerEmail, amountCents } = invoice
  return { amountCents, recipient: maskEmail(customerEmail) }
}
```

Returning `{ amountCents, recipient: customerEmail }` produces `PV2001` at the return expression. Passing that field through a template string to `Console.log` also fails. At runtime the generated action checks the caller and invoice tenant, then waits for the injected audit service to acknowledge its record before executing the body.

## Run the examples

From a checkout with Node 26.15.1 or later, run the following commands.

```sh
npm ci
node bin/policyvibe.mjs check examples/*.policy
node bin/policyvibe.mjs build examples/*.policy
node bin/policyvibe.mjs audit-matrix examples/*.policy
npm test
```

| Command | Result |
| --- | --- |
| `lower <files...>` | Writes lowered Vibe source to stdout after policy analysis. |
| `check <files...>` | Checks policy flows, then invokes the pinned native `vibe --noEmit`. |
| `build <files...>` | Writes JS, TypeScript declarations and composed source maps under `.policyvibe/js`, plus `.d.vibe.ts` files under `.policyvibe/types`. |
| `audit-matrix [--out-dir dir] <files...>` | Writes `matrix.json` and `matrix.md`. The default directory is `.policyvibe/audit`. |
| `prompt` | Prints the packaged agent skill. |

The billing example includes a refund with intent and completion records, an ID-based tenant-scoped lookup and a classified vault write. The healthcare example checks both the chart and the prescription before a clinician can renew a prescription. The TypeScript consumer decodes wire data, supplies identity and audit services and executes the emitted receipt action. [Billing](examples/billing.policy) · [Healthcare](examples/healthcare.policy) · [TypeScript consumer](examples/saas-ts-consumer/receipt.ts)

## Review the evidence

Start with the field and action inventory. Every negative fixture has a recorded command, exit status, diagnostic code and source position. The report explains what the tests establish, how latency was measured and which parts of the host application remain trusted. [Security matrix](docs/evidence/matrix.md) · [Machine-readable inventory](docs/evidence/matrix.json) · [Verification report](docs/evidence/README.md)

PolicyVibe is an alpha dialect. Policies, database adapters and sink implementations are trusted application code. The host supplies an authenticated principal and loads authoritative records. The language reference specifies the scope of the analyzer and the audit failure semantics. [Language reference](docs/language.md) · [Agent skill](SKILL.md)

## Lowering contract

The line-based [VibeLang 0.0.16 dialect types](https://raw.githubusercontent.com/roninjin10/agentvibe/69cec89fc1cc692ca13601af92d3b02a2dbd1a60/src/lowering.d.mts) are shared with AgentVibe. Refresh the exact copy from the repository root with

```sh
curl -fsSL https://raw.githubusercontent.com/roninjin10/agentvibe/69cec89fc1cc692ca13601af92d3b02a2dbd1a60/src/lowering.d.mts -o src/lowering.d.mts
```

When upgrading the pin, review the diff and update the SHA-256 in [the lowering test](test/lowering.test.mjs). Run `npm test` to check the copy offline, typecheck the public API and verify source spans.

## Tested diagnostic

<!-- smithers:examples -->
- An action must declare a required role or public access. The compiler reports `PV1001`. [Test](https://github.com/roninjin10/policyvibe/blob/main/test/docs.test.mjs#L25)
<!-- tests 5c2886d9e2d36da153e361d98aa9853c397bbc1cb59b7e684091f80abf1726af -->
<!-- /smithers:examples -->

[Refresh this example](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing the test.

## Lowering benchmark

From a checkout with Node 26.15.1, run `npm ci --ignore-scripts` once, then
`npm run --silent bench`. Each sample calls `lower()` from `policyvibe/lower` on
2 checked-in examples. The benchmark reads the files before timing and
doesn't run the generated programs.

Run `npm run --silent bench -- --check` for one pass without warmups or timing
samples. Both commands verify the output digest and reject a log statement that
exposes a personal email address (PV2001 at 6:19). The JSON names the failing
input in `rejected`. A missing or unexpected diagnostic stops the run.

The full benchmark reports import plus the first pass (`firstMs` and `firstCpuMs`),
then 31 whole-corpus wall times after 15 warmups, with median and p95 in
milliseconds. Compare runs on the same machine and Node version with matching
input and output hashes. Every pass checks the generated output outside the
timer. If it changes intentionally, review the code and source mappings before
updating the expected digest in [the benchmark](bench/lower.mjs).
