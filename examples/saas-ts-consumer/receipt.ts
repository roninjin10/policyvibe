import { Effect, Schema } from "effect";
import { AuditLog, Identity, type AuditEntry } from "policyvibe/runtime";
import {
  Invoice,
  type PolicyActor,
  exportReceipt,
} from "../../.policyvibe/js/examples/billing.policy.js";

export function receiptFromRequest(
  input: unknown,
  principal: PolicyActor,
  audit: AuditEntry[],
) {
  return Effect.gen(function* () {
    const invoice = yield* Schema.decodeUnknownEffect(Invoice)(input);
    const receipt = yield* exportReceipt(invoice);
    const summary: {
      readonly amountCents: number;
      readonly recipient: string;
    } = receipt;
    return summary;
  }).pipe(
    Effect.provideService(Identity, { actor: principal }),
    Effect.provideService(AuditLog, {
      append: (entry) =>
        Effect.sync(() => {
          audit.push(entry);
        }),
    }),
  );
}
