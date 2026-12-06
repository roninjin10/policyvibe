import { Effect, Schema } from "effect";
import {
  AuditLog,
  Identity,
  type Actor,
  type AuditEntry,
} from "policyvibe/runtime";
import {
  Invoice,
  exportReceipt,
} from "../../.policyvibe/js/examples/billing.policy.js";

export function receiptFromRequest(
  input: unknown,
  principal: Actor,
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
