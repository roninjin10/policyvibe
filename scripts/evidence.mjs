import {spawnSync} from "node:child_process"
import {readFileSync as read,writeFileSync as write,mkdirSync} from "node:fs"
import {performance} from "node:perf_hooks"
import {lower} from "policyvibe/lower"

const root="docs/evidence", files=["examples/billing.policy","examples/healthcare.policy"]
mkdirSync(root,{recursive:true})
const facts=[]
function run(args,status=0) {
  const command=[process.execPath,...args], start=performance.now()
  const result=spawnSync(command[0],command.slice(1),{encoding:"utf8"})
  const output=(result.stdout+result.stderr).trimEnd()
  if (result.status!==status) throw Error(command.slice(1).join(" ")+" returned "+result.status+"\n"+output)
  facts.push({cmd:"node "+args.join(" "),exit:status,milliseconds:Math.round(performance.now()-start)})
  return "$ node "+args.join(" ")+"\n"+output+"\n[exit "+status+"]\n"
}
const cli=["bin/policyvibe.mjs"]
const good=run([...cli,"check",...files])+run([...cli,"build",...files])
write(root+"/positive.log",good)
const cases=JSON.parse(read("test/rejections.json","utf8"))
let bad=""
for (const [name,{code,line,column}] of Object.entries(cases)) {
  const file="test/fixtures/bad-"+name+".policy",log=run([...cli,"check",file],1)
  if (!log.includes(code) || !log.includes(file+":"+line+":"+column)) throw Error(log)
  bad+=log+"\n"
}
write(root+"/rejections.log",bad)
run([...cli,"audit-matrix","--out-dir",root,...files])
write(root+"/tests.log",run(["--test","--test-reporter=spec",...["compiler","consumer","runtime"].map(s=>"test/"+s+".test.mjs")]))
const fixture={fileName:"examples/billing.policy",source:read(files[0],"utf8")}
const negative={fileName:"test/fixtures/bad-pii-template-leak.policy",source:read("test/fixtures/bad-pii-template-leak.policy","utf8")}
function measure(input,code) {
  const durations=[]
  for (let i=0;i<120;i++) {
    const start=performance.now(), result=lower(input), ms=performance.now()-start
    if (code ? !result.diagnostics.some(x=>x.code===code) : result.diagnostics.length) throw Error("Unexpected benchmark outcome")
    if (i>=20) durations.push(ms)
  }
  durations.sort((a,b)=>a-b)
  return {samples:durations.length,p50Ms:+durations[49].toFixed(3),p95Ms:+durations[94].toFixed(3)}
}
const versions=Object.fromEntries(["vibelang","vibelang-runtime","effect","typescript"].map(name=>[name,JSON.parse(read("node_modules/"+name+"/package.json")).version]))
const metrics={node:process.version,platform:process.platform,arch:process.arch,versions,
  warmLower:{billing:measure(fixture),templateRejection:measure(negative,"PV2001")},commands:facts}
write(root+"/measurements.json",JSON.stringify(metrics,null,2)+"\n")
console.log("Recorded",facts.length,"commands and two 100-sample warm measurements in",root)
