import {test} from "node:test"
import {spawnSync} from "node:child_process"
import {readFileSync as read,readdirSync as ls} from "node:fs"
import assert from "node:assert/strict"
import {Effect} from "effect"
import {receiptFromRequest} from "../examples/saas-ts-consumer/receipt.ts"
test("stock TypeScript checks success, error, environment, ID and redaction contracts",()=>{
  const r=spawnSync(process.execPath,["node_modules/typescript/bin/tsc","-p","examples/saas-ts-consumer/tsconfig.json"],{encoding:"utf8"})
  assert.equal(r.status,0,r.stdout+r.stderr)
})
test("an ordinary TypeScript host runs the emitted action",async()=>{
  const audit=[]
  const result=await Effect.runPromise(receiptFromRequest({id:"inv-8",tenantId:"north",amountCents:123,currency:"USD",customerEmail:"redacted@example.invalid",cardToken:"fixture"},
    {subject:"reader",tenantId:"north",roles:["SupportRead"]},audit))
  assert.deepEqual(result,{amountCents:123,recipient:"[REDACTED]"}); assert.equal(audit[0].event,"invoice.receipt")
})
test("distribution contains Vibe consumer sidecars and source maps to the policy source",()=>{
  const files=ls(".policyvibe",{recursive:true})
  assert.ok(files.some(p=>p.endsWith("billing.policy.d.vibe.ts")),files.join("\n"))
  const m=JSON.parse(read(".policyvibe/js/examples/billing.policy.js.map"))
  assert.equal(m.version,3)
  assert.ok(m.sources.some(s=>s.endsWith("/examples/billing.policy")),JSON.stringify(m.sources))
  assert.equal(m.sourcesContent[0],read("examples/billing.policy","utf8"))
})
