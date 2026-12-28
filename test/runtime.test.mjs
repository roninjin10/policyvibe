import { test } from "node:test";
import assert from "node:assert/strict";
import { Effect, Redacted, Schema, Result } from "effect";
import { Identity, AuditLog } from "policyvibe/runtime";
import * as billing from "../.policyvibe/js/examples/billing.policy.js";
import * as health from "../.policyvibe/js/examples/healthcare.policy.js";

const rawEmail = "fixture.person@example.invalid",
  rawToken = "fixture-card-token";
const invoice = Schema.decodeUnknownSync(billing.Invoice)({
  id: "inv-1",
  tenantId: "north",
  amountCents: 4900,
  currency: "USD",
  customerEmail: rawEmail,
  cardToken: rawToken,
});
const admin = { subject: "operator-7", tenantId: "north", roles: ["Admin"] };
function context({ actor = admin, failPhase, defect = false } = {}) {
  const entries = [],
    payments = [],
    order = [];
  function run(program) {
    return Effect.runPromise(
      Effect.result(
        program.pipe(
          Effect.provideService(billing.Payments, {
            refund: (id, cents) =>
              Effect.sync(() => {
                payments.push({ id, cents });
                order.push("refund");
                return "ref-7";
              }),
          }),
          Effect.provideService(Identity, { actor }),
          Effect.provideService(AuditLog, {
            append: (entry) =>
              Effect.suspend(() => {
                order.push(entry.phase);
                if (entry.phase === failPhase)
                  return defect
                    ? Effect.die("unavailable")
                    : Effect.fail("unavailable");
                entries.push(entry);
                return Effect.void;
              }),
          }),
        ),
      ),
    );
  }
  return { run, entries, payments, order };
}
test("inherited capability authorizes a same-tenant refund; intent is durable before payment", async () => {
  const c = context();
  const r = await c.run(billing.refundInvoice(invoice, 500));
  assert.ok(Result.isSuccess(r));
  assert.deepEqual(r.success, {
    reference: "ref-7",
    cents: 500,
    currency: "USD",
  });
  assert.deepEqual(c.order, ["before", "refund", "after"]);
  assert.deepEqual(
    c.entries.map((x) => x.event),
    ["invoice.refund", "invoice.refund"],
  );
  assert.deepEqual(Object.keys(c.entries[0]).sort(), [
    "event",
    "operationId",
    "outcome",
    "phase",
    "subject",
    "targets",
    "tenant",
    "timestampMillis",
  ]);
  assert.equal(c.entries[0].operationId, c.entries[1].operationId);
  assert.ok(c.entries[0].timestampMillis <= c.entries[1].timestampMillis);
  assert.equal(c.entries[0].targets[0].entity, "Invoice");
  assert.ok(Redacted.isRedacted(c.entries[0].targets[0].id));
  const serialized = JSON.stringify(c.entries);
  for (const value of [rawEmail, rawToken, admin.subject, admin.tenantId])
    assert.ok(!serialized.includes(value));
  assert.ok(Redacted.isRedacted(c.entries[0].subject));
});
for (const [tag, actor] of [
  ["Forbidden", { ...admin, roles: ["SupportRead"] }],
  ["CrossTenantAccess", { ...admin, tenantId: "south" }],
  ["Unauthenticated", null],
]) {
  test(tag + " prevents all business effects", async () => {
    const c = context({ actor }),
      r = await c.run(billing.refundInvoice(invoice, 200));
    assert.equal(r.failure._tag, tag);
    assert.deepEqual(c.order, ["denied"]);
    assert.equal(c.entries[0].outcome, tag);
    assert.deepEqual(c.entries[0].targets, []);
    assert.deepEqual(c.payments, []);
  });
}
for (const defect of [false, true])
  test(
    "audit " + (defect ? "defect" : "failure") + " before refund fails closed",
    async () => {
      const c = context({ failPhase: "before", defect }),
        r = await c.run(billing.refundInvoice(invoice, 500));
      assert.equal(r.failure._tag, "AuditFailure");
      assert.equal(r.failure.phase, "before");
      assert.deepEqual(c.order, ["before"]);
      assert.equal(c.payments.length, 0);
    },
  );
test("an after-audit failure is typed and preserves the successful intent", async () => {
  const c = context({ failPhase: "after" }),
    r = await c.run(billing.refundInvoice(invoice, 500));
  assert.equal(r.failure._tag, "AuditFailure");
  assert.equal(r.failure.phase, "after");
  assert.deepEqual(c.order, ["before", "refund", "after"]);
  assert.equal(c.entries.length, 1);
});
test("a failed business operation records its outcome and preserves the typed error", async () => {
  const c = context(),
    r = await c.run(billing.refundInvoice(invoice, 0));
  assert.equal(r.failure._tag, "InvalidRefund");
  assert.deepEqual(c.order, ["before", "after"]);
  assert.equal(c.entries[1].outcome, "failed");
  assert.deepEqual(c.payments, []);
});
test("schema decoding wraps PII and the receipt exposes only a constant mask", async () => {
  assert.ok(Redacted.isRedacted(invoice.customerEmail));
  assert.ok(Redacted.isRedacted(invoice.cardToken));
  assert.ok(!JSON.stringify(invoice).includes(rawEmail));
  const c = context(),
    r = await c.run(billing.exportReceipt(invoice));
  assert.deepEqual(r.success, { amountCents: 4900, recipient: "[REDACTED]" });
});
test("repository receives caller tenant and checks the result", async () => {
  const seen = [],
    c = context();
  const load = (row) =>
    billing.loadInvoice(invoice.id).pipe(
      Effect.provideService(billing.InvoiceStore, {
        row,
        read(tenant, id) {
          return Effect.sync(() => {
            seen.push([tenant, id]);
            return this.row;
          });
        },
      }),
    );
  assert.equal((await c.run(load(invoice))).success.id, invoice.id);
  assert.equal(
    (await c.run(load({ ...invoice, tenantId: "south" }))).failure._tag,
    "CrossTenantAccess",
  );
  assert.equal(
    (await c.run(load({ ...invoice, id: "wrong-id" }))).failure._tag,
    "RecordUnavailable",
  );
  assert.deepEqual(seen, Array(3).fill(["north", invoice.id]));
});
test("every scoped argument is checked before the pharmacy is called", async () => {
  const chart = Schema.decodeUnknownSync(health.PatientChart)({
    id: "c1",
    tenantId: "north",
    diagnosis: "private",
    patientName: "patient",
    visitCount: 3,
  });
  const rx = Schema.decodeUnknownSync(health.Prescription)({
    id: "r1",
    tenantId: "south",
    medication: "private",
    dispensingToken: "secret",
    refills: 2,
  });
  const c = context({ actor: { ...admin, roles: ["MedicalDirector"] } });
  const result = await c.run(
    health.renewPrescription(chart, rx).pipe(
      Effect.provideService(health.Pharmacy, {
        renew: () => Effect.die("must not run"),
      }),
    ),
  );
  assert.equal(result.failure._tag, "CrossTenantAccess");
  assert.deepEqual(c.order, ["denied"]);
  assert.deepEqual((await c.run(health.viewChart(chart))).success, {
    diagnosis: "[REDACTED]",
    visits: 3,
  });
  assert.equal(
    (await c.run(health.claimSummary(chart))).failure._tag,
    "Forbidden",
  );
});
test("explicit public and unaudited status needs no services", async () => {
  assert.equal(await Effect.runPromise(billing.billingStatus()), "ready");
});
test("an action can load by branded ID under the caller's tenant", async () => {
  const c = context();
  const result = await c.run(
    billing.lookupReceipt(invoice.id).pipe(
      Effect.provideService(billing.InvoiceStore, {
        read: (tenant, id) =>
          tenant === admin.tenantId && id === invoice.id
            ? Effect.succeed(invoice)
            : Effect.die("wrong query"),
      }),
    ),
  );
  assert.deepEqual(result.success, {
    amountCents: 4900,
    recipient: "[REDACTED]",
  });
  assert.equal(c.entries[0].event, "receipt.lookup");
});
test("tenant brand and schema reject empty identifiers", () => {
  assert.ok(billing.TenantId.is("north"));
  assert.ok(!billing.TenantId.is(""));
  assert.throws(() =>
    Schema.decodeUnknownSync(billing.Invoice)({
      id: "",
      tenantId: "",
      currency: "USD",
      amountCents: 1,
      customerEmail: "x",
      cardToken: "y",
    }),
  );
});
test("the vault receives a classified wrapper and no plaintext enters the audit", async () => {
  const customer = Schema.decodeUnknownSync(billing.Customer)({
    id: "cust-10",
    tenantId: "north",
    email: rawEmail,
    displayId: "client-1",
  });
  const values = [],
    c = context();
  const r = await c.run(
    billing.archiveContact(customer).pipe(
      Effect.provideService(billing.ContactVault, {
        persist: (email) =>
          Effect.sync(() => {
            values.push(email);
          }),
      }),
    ),
  );
  assert.ok(Result.isSuccess(r));
  assert.equal(values.length, 1);
  assert.ok(Redacted.isRedacted(values[0]));
  assert.deepEqual(c.order, ["before", "after"]);
  assert.ok(!JSON.stringify(c.entries).includes(rawEmail));
});
