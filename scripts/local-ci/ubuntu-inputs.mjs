import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const groups = ['dependencies','devDependencies','optionalDependencies','peerDependencies']
function requireValid(ok) {
  if (!ok) throw Error('UNEXPECTED_DEPENDENCY')
}

const range = spec => typeof spec === 'string' && /^[a-z0-9*~^<>=| .+-]+$/i.test(spec)
function checkOverrides(value,depth=0) {
  requireValid(record(value) && depth < 32)
  for (const [key,spec] of Object.entries(value)) {
    const at = key.lastIndexOf('@')
    requireValid(key === '.' || (at > 0 ? namePattern.test(key.slice(0,at)) && range(key.slice(at+1)) : namePattern.test(key)))
    if (record(spec)) checkOverrides(spec,depth+1)
    else requireValid(range(spec))
  }
}

function checkSpecs(pkg,root=true) {
  requireValid(record(pkg) && (!root || !Object.hasOwn(pkg,'workspaces')))
  if (Object.hasOwn(pkg,'overrides')) checkOverrides(pkg.overrides)
  for (const key of groups) {
    if (!Object.hasOwn(pkg,key)) continue
    requireValid(record(pkg[key]))
    for (const [name,spec] of Object.entries(pkg[key])) {
      requireValid(namePattern.test(name) && range(spec))
    }
  }
}

// npm v2 also carries a legacy tree. Never accept an alternate source there.
function checkLegacy(tree,packages,parent='',depth=0) {
  requireValid(record(tree) && depth < 64)
  for (const [name,item] of Object.entries(tree)) {
    const path = parent+'node_modules/'+name
    const pkg = packages[path]
    requireValid(namePattern.test(name) && record(item) && record(pkg))
    for (const key of ['resolved','integrity','version']) requireValid(item[key] === pkg[key])
    if (Object.hasOwn(item,'dependencies')) checkLegacy(item.dependencies,packages,path+'/',depth+1)
  }
}

export function validateInputs(manifest,lock) {
  checkSpecs(manifest)
  requireValid(record(lock) && [2,3].includes(lock.lockfileVersion) && record(lock.packages))
  if (Object.hasOwn(lock,'dependencies')) checkLegacy(lock.dependencies,lock.packages)
  const root = lock.packages['']
  checkSpecs(root)
  requireValid(Object.keys(lock.packages).length > 1)
  for (const group of groups) requireValid(isDeepStrictEqual(manifest[group],root[group]))
  for (const [key,pkg] of Object.entries(lock.packages)) {
    if (key === '') continue
    checkSpecs(pkg,false)
    const parts = key.split(/(?:^|\/)node_modules\//)
    requireValid(parts.shift() === '' && parts.length && parts.every(name=>namePattern.test(name)))
    const name = parts.at(-1)
    requireValid(!pkg.link && (!Object.hasOwn(pkg,'name') || pkg.name === name))
    requireValid(typeof pkg.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?(?:\+[a-z0-9.-]+)?$/i.test(pkg.version))
    const file = name.split('/').at(-1) + '-' + pkg.version + '.tgz'
    requireValid(pkg.resolved === 'https://registry.npmjs.org/' + name + '/-/' + file)
    requireValid(typeof pkg.integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(pkg.integrity))
    requireValid(Buffer.from(pkg.integrity.slice(7),'base64').toString('base64') === pkg.integrity.slice(7))
  }
  for (const group of ['dependencies','devDependencies']) {
    for (const name of Object.keys(root[group] ?? {})) requireValid(Object.hasOwn(lock.packages,'node_modules/'+name))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir,revision] = process.argv.slice(2)
  requireValid(/^[a-f0-9]{40}$/.test(revision))
  const files = ['package.json','package-lock.json']
  const bytes = files.map(file=>execFileSync('git',['--git-dir='+join(dir,'revision.git'),'cat-file','blob',revision+':'+file],{maxBuffer:16*1024*1024}))
  validateInputs(...bytes.map(data=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))))
  files.forEach((file,i)=>writeFileSync(join(dir,file),bytes[i],{flag:'wx'}))
}
