import { Clock, Context, Data, Effect, Exit, Option, Redacted } from "effect";

export class Forbidden extends Data.TaggedError("Forbidden")<{}> {}
export class CrossTenantAccess extends Data.TaggedError(
  "CrossTenantAccess",
)<{}> {}
export class Unauthenticated extends Data.TaggedError("Unauthenticated")<{}> {}
export class RecordUnavailable extends Data.TaggedError(
  "RecordUnavailable",
)<{}> {}
export class AuditFailure extends Data.TaggedError("AuditFailure")<{
  readonly phase: Phase;
  readonly operationId: string;
  readonly event: string;
}> {}
export type Classification = "public" | "pii" | "phi" | "secret";
export type Phase = "before" | "after" | "denied";
export type Outcome =
  | "authorized"
  | "succeeded"
  | "failed"
  | "Forbidden"
  | "CrossTenantAccess"
  | "Unauthenticated";
export interface Actor {
  readonly subject: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}
export class Identity extends Context.Service<
  Identity,
  { readonly actor: Actor | null }
>()("policyvibe/Identity") {}
export interface AuditEntry {
  readonly event: string;
  readonly operationId: string;
  readonly timestampMillis: number;
  readonly targets: readonly {
    readonly entity: string;
    readonly id: Redacted.Redacted<string>;
  }[];
  readonly phase: Phase;
  readonly outcome: Outcome;
  readonly subject: Redacted.Redacted<string> | null;
  readonly tenant: Redacted.Redacted<string> | null;
}
export class AuditLog extends Context.Service<
  AuditLog,
  {
    readonly append: (entry: AuditEntry) => Effect.Effect<void, unknown>;
  }
>()("policyvibe/AuditLog") {}
interface Target {
  readonly entity: string;
  readonly row: { readonly id: string; readonly tenantId?: string };
}
interface AuditPolicy {
  readonly event: string;
  readonly after: boolean;
}

function authorize(
  accepted: readonly string[] | null,
  scoped: readonly { readonly tenantId: string }[],
) {
  return Effect.gen(function* () {
    const { actor } = yield* Identity;
    if (!actor?.subject || !actor.tenantId)
      return yield* Effect.fail(new Unauthenticated());
    if (accepted && !actor.roles.some((role) => accepted.includes(role)))
      return yield* Effect.fail(new Forbidden());
    if (scoped.some((row) => row.tenantId !== actor.tenantId))
      return yield* Effect.fail(new CrossTenantAccess());
    return actor;
  });
}
function envelope(
  event: string,
  actor: Actor | null,
  targets: readonly Target[],
) {
  return {
    event,
    operationId: globalThis.crypto.randomUUID(),
    subject: actor ? Redacted.make(actor.subject) : null,
    tenant: actor ? Redacted.make(actor.tenantId) : null,
    targets: Object.freeze(
      targets.map(({ entity, row }) =>
        Object.freeze({ entity, id: Redacted.make(row.id) }),
      ),
    ),
  };
}
function append(
  base: ReturnType<typeof envelope>,
  phase: Phase,
  outcome: Outcome,
) {
  return Effect.gen(function* () {
    const log = yield* AuditLog;
    const timestampMillis = yield* Clock.currentTimeMillis;
    const entry: AuditEntry = Object.freeze({
      ...base,
      phase,
      outcome,
      timestampMillis,
    });
    yield* Effect.suspend(() => log.append(entry)).pipe(
      Effect.catchCause(() =>
        Effect.fail(
          new AuditFailure({
            phase,
            operationId: base.operationId,
            event: base.event,
          }),
        ),
      ),
    );
  });
}
function withAudit<A, E, R>(
  policy: AuditPolicy,
  actor: Actor | null,
  targets: readonly Target[],
  body: Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const base = envelope(policy.event, actor, targets);
    yield* append(base, "before", "authorized");
    if (!policy.after) return yield* body;
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(restore(body));
        yield* append(
          base,
          "after",
          Exit.isSuccess(exit) ? "succeeded" : "failed",
        );
        if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
        return exit.value;
      }),
    );
  });
}
export function guard<A, E, R>(
  policy: AuditPolicy & { readonly accepted: readonly string[] | null },
  rows: readonly { readonly tenantId: string }[],
  targets: readonly Target[],
  body: Effect.Effect<A, E, R>,
) {
  return Effect.matchEffect(authorize(policy.accepted, rows), {
    onSuccess: (actor) => withAudit(policy, actor, targets, body),
    onFailure: (denial) =>
      Effect.gen(function* () {
        const { actor } = yield* Identity;
        yield* append(envelope(policy.event, actor, []), "denied", denial._tag);
        return yield* Effect.fail(denial);
      }),
  });
}
export function guardPublic<A, E, R>(
  policy: AuditPolicy,
  targets: readonly Target[],
  body: Effect.Effect<A, E, R>,
) {
  return Effect.flatMap(Effect.serviceOption(Identity), (identity) =>
    withAudit(policy, Option.getOrNull(identity)?.actor ?? null, targets, body),
  );
}
export function guardUnaudited<A, E, R>(
  accepted: readonly string[] | null,
  rows: readonly { readonly tenantId: string }[],
  body: Effect.Effect<A, E, R>,
) {
  return Effect.flatMap(authorize(accepted, rows), () => body);
}
// The adapter always receives the authenticated tenant. Check its output too.
export function scopedRead<
  Id,
  Row extends { readonly tenantId: string; readonly id: Id },
  E,
  R,
>(read: (tenant: string, id: Id) => Effect.Effect<Row, E, R>, id: Id) {
  return Effect.gen(function* () {
    const { actor } = yield* Identity;
    if (!actor?.subject || !actor.tenantId)
      return yield* Effect.fail(new Unauthenticated());
    const row = yield* read(actor.tenantId, id);
    if (row.tenantId !== actor.tenantId)
      return yield* Effect.fail(new CrossTenantAccess());
    if (row.id !== id) return yield* Effect.fail(new RecordUnavailable());
    return row;
  });
}
export type Classified<T> = Redacted.Redacted<T>;
