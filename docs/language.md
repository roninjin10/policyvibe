# The PolicyVibe language

A policy module adds seven contextual declaration forms to VibeLang. New declarations start at module scope. Their names are ordinary identifiers elsewhere. Body expressions, service definitions, imports, schema declarations and refinements use Vibe syntax. Each input line has the same number in the lowered program.

## Identity and permissions

```typescript
tenant Practice
role Clinician grants "chart.read", "prescription.write"
role MedicalDirector inherits Clinician
role OfficeAdmin inherits MedicalDirector, Billing
role Billing grants "claim.read"
```

A module can name one tenant identity before its entities. The default is `TenantId`. Tenant IDs are refined, nonempty strings. A role exposes a typed constant with its name, parents and effective permissions. Modules with roles also export the literal unions `PolicyRole` and `PolicyPermission`, and a `PolicyActor` type for host authentication adapters. Inheritance is transitive. The compiler resolves the graph across the module, including forward references, and rejects cycles, unknown parents and collisions between role and capability names.

`requires role "Clinician"` accepts that role or a descendant. `requires role "chart.read"` accepts a role that grants or inherits the capability. Host adapters put granted role names on the principal. Use the `Identity` service to bind the principal derived from the authenticated session.

## Records, lookup and classification

```typescript
entity Invoice scoped by tenant {
  @public amountCents: number
  @pii customerEmail: string
  @secret cardToken: string
}
global entity Formulary {
  revision: number
}
```

Each entity exports a nominal `NameId`, an Effect schema and its decoded TypeScript type under `Name`, and a frozen `NameClassification` map. `id` and, for scoped entities, `tenantId` are generated readonly fields. Their wire schemas reject empty strings. Declare other fields one per line or separate them with semicolons. An unannotated field is public. Classified primitive types are `string`, `number` and `boolean`. A public field may name a Vibe schema value. Use branded foreign keys for relationships.

Decoding `Schema.decodeUnknownEffect(Invoice)(row)` wraps classified wire values with `Schema.RedactedFromValue` and a classification label. This protects ordinary inspection and serialization of the decoded object. Schema encoding and explicit unwrapping belong inside trusted adapters.

A scoped entity generates an Effect service `NameStore` and a guarded loader `loadName(id)`. The adapter's `read(tenant, id)` must apply both selectors to its query. The loader derives the tenant from `Identity`, verifies the returned tenant and ID, and returns typed failures. A wrong tenant yields `CrossTenantAccess`. A wrong record ID yields `RecordUnavailable`. Direct store access and caller-supplied tenant arguments in an action produce `PV1004`.

For HTTP requests, accept a record ID, resolve it through the guarded loader and decode storage rows. An entity parameter is a trusted snapshot. A tenant ID asserted in a request body cannot establish record ownership. Actions copy entity arguments before checking them. Each scoped argument is checked independently.

## Sinks and redaction

```typescript
sink Console.log rejects @pii, @phi, @secret
sink Webhook.send rejects @pii, @phi, @secret
sink EncryptedVault.write allows @pii, @phi
redact maskEmail(value: @pii string): string
```

A sink declaration describes the named callable supplied by the application. A reject list blocks the listed labels. An allow list admits only its listed sensitive labels. Console output and action responses require public values. Calls without a sink contract also require public arguments. The sink implementation owns encryption, retention and destination access control.

A redactor generates a typed, pure function returning the fixed public string `"[REDACTED]"`. It ignores its wrapped argument. Its declared input label must cover the argument's flow. This form handles classified strings. It has no user-written body that could accidentally return the original value.

The action analyzer follows entity parameters, checked loader results, immutable aliases, renamed destructuring, template interpolations, object fields and spreads. It combines labels through expressions and checks return values, thrown values and calls. It conservatively rejects classified writes to mutable state and opaque closures. Literal `match` alternatives and expression recovery handlers have an analyzer view that preserves character positions. Other Vibe constructs that the analyzer cannot interpret with classified inputs produce `PV2003`. Vibe receives the original body text.

## Actions and auditing

```typescript
action renewPrescription(chart: PatientChart, rx: Prescription)
  requires role "prescription.write" audited as "prescription.renew" before and after {
  const pharmacy = try Pharmacy
  const confirmation = try pharmacy.renew(rx.id)
  return { confirmation, medication: hideMedication(rx.medication) }
}
```

Action parameters use named local entity types, generated IDs, primitive scalars or local scalar brands. Each action declares exactly one authorization clause and one audit clause. Prefixing a declaration with `export` is optional. Policy entities, actions, redactors and roles are exported.

| Header | Behavior |
| --- | --- |
| `requires role "name"` | Demands an authenticated principal with an accepted role. |
| `public` | Allows an anonymous caller for an unscoped operation. Scoped inputs and loads still demand an authenticated tenant. |
| `audited as "event"` | The audit service must acknowledge the intent before the body runs. An authorization denial at action entry records its reason and omits target IDs. |
| `audited as "event" before and after` | Adds a completion record with `succeeded` or `failed`. Both entries share an operation ID. |
| `unaudited reason "..."` | Requires a nonempty justification in the matrix. The action needs no audit service. |

`AuditLog.append(entry)` is an injected Effect. A production adapter should resolve it only once the record is durable. Each entry contains the static event name, operation ID, timestamp, phase, outcome, redacted subject and tenant, and redacted IDs of entity parameters. A denial records the error tag. Business arguments, response bodies and exception messages are excluded.

Expected authorization errors are `Unauthenticated`, `Forbidden` and `CrossTenantAccess`. Audit write failures and adapter defects become `AuditFailure` with a phase, event and operation ID. A failed intent blocks business effects. A failed completion can follow a successful external payment. Reconcile that operation before retrying. An outbox or an idempotent payment adapter is the host's responsibility.

## Diagnostics

| Code | Meaning and repair |
| --- | --- |
| PV0001 / PV0002 | Correct the declaration syntax or conflicting declaration or field. |
| PV1001 | Add `requires role` or `public`. |
| PV1002 | Name an audit event or document the audit exception. |
| PV1003 | Resolve the role graph or capability reference. |
| PV1004 | Use a verifiably scoped parameter or call the generated loader directly with an ID. |
| PV2001 | Classified data reaches a forbidden boundary. Select public fields or redact the classified value. |
| PV2002 | An action response contains a secret, including inside a container. Remove it or use its declared redactor. |
| PV2003 | A binding shadows policy machinery or the analyzer cannot prove a classified flow. Simplify the expression at the reported position. |
| TS… / EK… | The underlying Vibe compiler reported a type or language error. The CLI maps it back to the domain source. |

## Compiler and TypeScript integration

`import { lower } from "policyvibe/lower"` exposes the synchronous VIP-84 interface. Pass `{fileName, source}`. A valid result has `code`, `diagnostics: []` and copied-text `segments`. An invalid result has empty code and source-addressed diagnostics. Span lines and UTF-16 columns are one-based. Lowering preserves LF, CR, CRLF, U+2028 and U+2029 line endings, counting CRLF as one break. Generated glue maps to column one on its source line.

The CLI materializes exclusive, temporary `.policy.vibe` siblings to preserve relative imports, runs the pinned native compiler, then removes only the files it created. For related policy modules, import the sibling `./name.policy.vibe` and pass both source files to the CLI. Import ordinary TS or Vibe modules normally. Use the generated `.policy.js` from ordinary TypeScript. Stock `tsc` resolves its sibling `.d.ts`. The Vibe compiler also produces `.d.vibe.ts` sidecars. Source maps compose Vibe's emitted positions with the policy segments. [Executable TS consumer](../examples/saas-ts-consumer/receipt.ts)

VIP-84 is a proposal. Version 0.0.16 uses this CLI build step. The lowerer follows the proposal's contract and the line-preserving architecture used by the ThreeVibe and FucoryTweetLang front ends. [VIP-84](https://github.com/smithersai/vibelang/blob/vibe/docs/design/vips/0084-project-file-types.md) · [VIP-83](https://github.com/smithersai/vibelang/blob/vibe/docs/design/vips/0083-brand-declarations.md) · [Vibe a Lang](https://github.com/smithersai/vibelang/blob/vibe/docs/user/src/vibelang-features/vibe-a-lang.md)

## Assurance boundary

PolicyVibe checks explicit data flows in declared actions within one policy module. A classification is as accurate as its declaration. Plain Vibe helpers, foreign code, supplied services, the identity provider and authors of sink contracts are trusted. Their implementations require review, especially if they can issue independent database queries or decode confidential data. The checker supplies no whole-program proof against hostile JavaScript, reflective access, covert channels, malicious adapters or deliberately weakened declarations. The matrix records the policy implemented by the checked modules. Organizational controls and compliance certification require independent evidence.

## Tested diagnostic

<!-- smithers:examples -->
- An action must declare a required role or public access. The compiler reports `PV1001`. [Test](https://github.com/roninjin10/policyvibe/blob/main/test/docs.test.mjs#L25)
<!-- tests 5c2886d9e2d36da153e361d98aa9853c397bbc1cb59b7e684091f80abf1726af -->
<!-- /smithers:examples -->
