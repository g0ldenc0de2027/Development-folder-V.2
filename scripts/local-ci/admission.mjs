import {createHash} from 'node:crypto'

function canonical(value, ancestors=new Set()) {
  if(value===null || typeof value==='boolean' || typeof value==='string' || Number.isFinite(value))
    return JSON.stringify(value)
  if(typeof value!=='object' || ancestors.has(value)) throw TypeError('INVALID_JSON')
  ancestors.add(value)
  try {
    if(Array.isArray(value))
      return '['+Array.from({length:value.length},(_,i)=>canonical(value[i],ancestors)).join(',')+']'
    const proto=Object.getPrototypeOf(value)
    if(proto!==Object.prototype && proto!==null) throw TypeError('INVALID_JSON')
    return '{'+Object.keys(value).sort().map(key=>
      JSON.stringify(key)+':'+canonical(value[key],ancestors)).join(',')+'}'
  } finally { ancestors.delete(value) }
}

export const fingerprint = value => createHash('sha256').update(canonical(value)).digest('hex')
const admissionDigest = (policy,checks) => fingerprint([policy,
  [...checks].sort((a,b)=>a.id < b.id ? -1 : a.id > b.id ? 1 : 0)])
const requireThat = (condition, code) => { if (!condition) throw Error(code) }
const revision = s => typeof s==='string' && /^[a-f0-9]{40}$/.test(s)
const percent = n => Number.isFinite(n) && n>=0 && n<=100

// The expected policy and hashes come from a separate trusted control plane.
export function verify(policy, reports, checks) {
  const {head,base,merge,tree,jobs,minCoverage,hashes}=policy
  requireThat(!('targetRef' in policy) || policy.targetRef==='refs/heads/main','TARGET_REF')
  requireThat(typeof policy.repository==='string' && /^[\w.-]+\/[\w.-]+$/.test(policy.repository),'REPOSITORY')
  requireThat([head,base,merge,tree].every(revision) && new Set([head,base,merge]).size===3,'REVISION')
  requireThat(percent(minCoverage) && Array.isArray(jobs) && jobs.length>0 &&
    new Set(jobs.map(j=>j.id)).size===jobs.length,'POLICY')
  requireThat(Array.isArray(reports) && reports.length===jobs.length*2,'INCOMPLETE')
  const expected=new Map()
  for(const target of ['source','merge']) for(const job of jobs) {
    const {id,platform,tests}=job
    requireThat(typeof id==='string' && /^[a-z0-9.-]+$/.test(id) &&
      ['linux','windows'].includes(platform) && Number.isSafeInteger(tests) && tests>0,'JOB')
    expected.set(target+':'+id,job)
  }
  for(const report of reports) {
    const key=report.target+':'+report.id
    const job=expected.get(key)
    requireThat(['source','merge'].includes(report.target) && job && report.id===job.id && report.platform===job.platform,'UNEXPECTED_JOB')
    expected.delete(key)
    requireThat(report.sha===(report.target==='source'?head:merge) &&
      (report.target==='source' || (report.tree===tree &&
        JSON.stringify(report.parents)===JSON.stringify([base,head]))),'HISTORY')
    requireThat(report.status==='PASS' && report.skipped===0 && report.failed===0 &&
      report.passed===job.tests && percent(report.coverage) && report.coverage>=minCoverage,'QUALITY')
    requireThat(fingerprint(report)===hashes[key],'HASH')
  }
  const required=policy.checks
  requireThat(Array.isArray(required) && required.length>0 && required.every(x=>typeof x==='string' && x) &&
    new Set(required).size===required.length && Array.isArray(checks) && checks.length===required.length &&
    new Set(checks.map(c=>c.id)).size===checks.length &&
    checks.every(c=>required.includes(c.id) && c.sha===merge),'CHECKS')
  const billing=checks.every(c=>c.status==='not_started' && c.code==='BILLING_LIMIT')
  requireThat(checks.every(c=>c.status==='success' && !c.code) ||
    (billing && policy.allowBillingFallback===true && jobs.some(j=>j.platform==='windows') &&
      jobs.some(j=>j.platform==='linux')),'CLOUD')
  return {basis:billing?'LOCAL_BILLING':'CLOUD',digest:admissionDigest(policy,checks)}
}

// Snapshot just the fields used below. Adapter records can contain getters or
// throw during reflection. Missing branch metadata must leave the branch intact.
function mergeFields(record,keys) {
  if(record===null || typeof record!=='object' || Array.isArray(record)) return null
  try {
    const proto=Object.getPrototypeOf(record)
    if(proto!==null && proto!==Object.prototype) return null
    const fields=Object.create(null)
    for(const key of keys) {
      const field=Object.getOwnPropertyDescriptor(record,key)
      if(!field) continue
      if(!Object.hasOwn(field,'value')) return null
      fields[key]=field.value
    }
    return fields
  } catch { return null }
}

export function afterMerge(policy, actual) {
  policy=mergeFields(policy,['repository','tree','head','base'])
  actual=mergeFields(actual,['repository','sha','tree','checkedSha','ci','parent','branch','inUse'])
  if(!policy || !actual) return 'INCIDENT'
  if(typeof policy.repository!=='string' || !policy.repository || actual.repository!==policy.repository ||
    !revision(policy.tree) || !revision(policy.head) || !revision(actual.sha) ||
    actual.tree!==policy.tree || actual.checkedSha!==actual.sha || actual.ci!=='success' ||
    !revision(policy.base) || actual.parent!==policy.base) return 'INCIDENT'
  return actual.branch===policy.head && actual.inUse===false?'CLEANUP_ELIGIBLE':'KEEP_BRANCH'
}

// A receipt is authoritative only for this operation. The adapter must enforce
// uniqueness of the key and compare current revisions atomically on write.
export async function reconcile(input, consent, adapter) {
  const {policy,reports,checks,action}=input
  requireThat(['publish','merge'].includes(action),'ACTION')
  const {digest}=verify(policy,reports,checks)
  const key=fingerprint([action,digest])
  const receipt=await adapter.lookup(key)
  const confirm=r=>r?.key===key && r.applied===true?'APPLIED':'UNKNOWN'
  if(receipt) return confirm(receipt)
  const current=await adapter.current()
  requireThat(current.repository===policy.repository && current.head===policy.head && current.base===policy.base &&
    current.merge===policy.merge && current.allowed===true && consent?.key===key &&
    consent.revoked===false && Number.isSafeInteger(consent.expires) && consent.expires>Date.now() &&
    admissionDigest(policy,checks)===digest,'STALE_OR_DENIED')
  const request={key,action,expires:consent.expires,repository:policy.repository,head:policy.head,base:policy.base,merge:policy.merge}
  try { return confirm(await adapter.apply(request)) }
  catch {
    try { return confirm(await adapter.lookup(key)) }
    catch { return 'UNKNOWN' }
  }
}
