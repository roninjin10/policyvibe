import type { Effect } from "effect";
import {
  type AuditLog,
  type Identity,
  type CrossTenantAccess,
  type Forbidden,
  type Unauthenticated,
  type AuditFailure,
} from "policyvibe/runtime";
import {
  Invoice,
  type PolicyPermission,
  type PolicyRole,
  Customer,
  refundInvoice,
  exportReceipt,
  InvoiceId,
  CustomerId,
} from "../../.policyvibe/js/examples/billing.policy.js";

export function typeContracts(
  invoice: Invoice,
  customer: Customer,
  customerId: CustomerId,
) {
  const program: Effect.Effect<
    { amountCents: number; recipient: string },
    CrossTenantAccess | Forbidden | Unauthenticated | AuditFailure,
    Identity | AuditLog
  > = exportReceipt(invoice);
  // @ts-expect-error A customer cannot stand in for an invoice.
  exportReceipt(customer);
  // @ts-expect-error The payment amount must be numeric.
  refundInvoice(invoice, "12");
  // @ts-expect-error IDs from different repositories are nominally distinct.
  const id: InvoiceId = customerId;
  // @ts-expect-error A PII field is wrapped at runtime.
  const raw: string = invoice.customerEmail;
  const required: PolicyPermission = "receipt.read";
  // @ts-expect-error Principals hold role names. Capabilities are granted by roles.
  const invalidRole: PolicyRole = required;
  return program;
}
