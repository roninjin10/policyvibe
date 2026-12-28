---
name: policyvibe
description: Write and review PolicyVibe .policy modules for tenant-scoped authorization, classified fields, redaction and Effect audit logging. Use when implementing policies or diagnosing PV errors.
---

# PolicyVibe

Write business operations as `action` declarations. Put the role or capability and stable audit event in the header. Give a public endpoint an explicit `public` clause. Use `unaudited reason "..."` only when the operation actually has that exception.

```typescript
action receipt(invoice: Invoice) requires role "receipt.read" audited as "invoice.receipt" {
  return { cents: invoice.amountCents, email: maskEmail(invoice.customerEmail) }
}
```

- Declare capabilities with `role Billing grants "billing.refund"` and reuse them with `role Admin inherits Billing`. The host supplies role names through `Identity`.
- Declare tenant-owned records with `entity Name scoped by tenant`. The compiler supplies `id`, `tenantId`, the schema and `loadName(id)`. Give the loader a branded ID. Supply full entity arguments only from an authoritative data source.
- Mark sensitive fields `@pii`, `@phi` or `@secret`. Keep classified aliases immutable. Select public fields explicitly when building responses. For a safe placeholder declare `redact maskEmail(value: @pii string): string`.
- Put a sink contract on its actual module-level callable, such as `sink EncryptedVault.write allows @pii, @phi`. Implement the storage and encryption in the trusted adapter. A declared sink receives an Effect `Redacted` wrapper.
- Use `audited as "invoice.refund" before and after` for a completion record. Handle `AuditFailure.phase` and `operationId` when reconciling external side effects.
- Keep the body in ordinary Vibe syntax. Run `policyvibe check file.policy` after an edit. The original source position identifies the failing expression. For `PV2003`, isolate a computation on public values so the analyzer can follow the boundary.

From this repository, invoke the CLI with `node bin/policyvibe.mjs`. Run `npm test` to exercise the generated code and `npm run evidence` to refresh the audit inventory and rejection transcripts. For grammar, trusted adapter responsibilities and error codes, read the [language reference](docs/language.md).

## Tested diagnostic

<!-- smithers:examples -->
- An action must declare a required role or public access. The compiler reports `PV1001`. [Test](https://github.com/roninjin10/policyvibe/blob/main/test/docs.test.mjs#L25)
<!-- tests 5c2886d9e2d36da153e361d98aa9853c397bbc1cb59b7e684091f80abf1726af -->
<!-- /smithers:examples -->
