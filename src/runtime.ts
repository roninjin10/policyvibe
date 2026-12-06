import { Context, Data, Effect, Redacted } from "effect"

export class Forbidden extends Data.TaggedError("Forbidden")<{}> {}
export class CrossTenantAccess extends Data.TaggedError("CrossTenantAccess")<{}> {}
export class Unauthenticated extends Data.TaggedError("Unauthenticated")<{}> {}
export class RecordUnavailable extends Data.TaggedError("RecordUnavailable")<{}> {}
export class AuditFailure extends Data.TaggedError("AuditFailure")<{ readonly phase: Phase }> {}
export type Classification = "public" | "pii" | "phi" | "secret"
export type Phase = "before" | "after"
export interface Actor {
  readonly subject: string
  readonly tenantId: string
  readonly roles: readonly string[]
}
export class Identity extends Context.Service<Identity, { readonly actor: Actor | null }>()("policyvibe/Identity") {}
export interface AuditEntry {
  readonly event: string
  readonly phase: Phase
  readonly subject: Redacted.Redacted<string> | null
  readonly tenant: Redacted.Redacted<string> | null
}
export class AuditLog extends Context.Service<AuditLog, {
  readonly append: (entry: AuditEntry) => Effect.Effect<void, unknown>
}>()("policyvibe/AuditLog") {}
export interface Policy {
  readonly accepted: readonly string[] | null
  readonly event: string | null
  readonly after: boolean
}

function audit(event: string, phase: Phase, actor: Actor | null) {
  return Effect.gen(function* () {
    const log = yield* AuditLog
    const entry: AuditEntry = Object.freeze({ event, phase,
      subject: actor ? Redacted.make(actor.subject) : null,
      tenant: actor ? Redacted.make(actor.tenantId) : null })
    yield* Effect.suspend(() => log.append(entry)).pipe(
      Effect.catchCause(() => Effect.fail(new AuditFailure({ phase }))))
  })
}

export function guard<A, E, R>(policy: Policy, records: readonly { readonly tenantId: string }[], body: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const { actor } = yield* Identity
    if (policy.accepted !== null || records.length > 0) {
      if (!actor || !actor.tenantId || !actor.subject) return yield* Effect.fail(new Unauthenticated())
      if (policy.accepted && !actor.roles.some(role => policy.accepted!.includes(role)))
        return yield* Effect.fail(new Forbidden())
      if (records.some(record => record.tenantId !== actor.tenantId))
        return yield* Effect.fail(new CrossTenantAccess())
    }
    if (policy.event !== null) yield* audit(policy.event, "before", actor)
    const result = yield* body
    if (policy.event !== null && policy.after) yield* audit(policy.event, "after", actor)
    return result
  })
}

// The adapter always receives the authenticated tenant. Check its output too.
export function scopedRead<Id, Row extends { readonly tenantId: string }, E, R>(
  read: (tenant: string, id: Id) => Effect.Effect<Row, E, R>, id: Id
) {
  return Effect.gen(function* () {
    const { actor } = yield* Identity
    if (!actor?.subject || !actor.tenantId) return yield* Effect.fail(new Unauthenticated())
    const row = yield* read(actor.tenantId, id)
    if (row.tenantId !== actor.tenantId) return yield* Effect.fail(new CrossTenantAccess())
    return row
  })
}
export type Classified<T> = Redacted.Redacted<T>
