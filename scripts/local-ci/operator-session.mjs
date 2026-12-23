import {randomBytes} from 'node:crypto'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,openSync,closeSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs'

export function nonce() {
  return randomBytes(24).toString('hex')
}

// Only a local operator receives the credential. Never put it in a URL or response.
export function operatorSession(server,root=homedir()) {
  const key=randomBytes(32).toString('hex')
  const dir=mkdtempSync(join(root,'.df-local-ci-'))
  const path=join(dir,'operator.key')
  let active=false
  let created=false
  try {
    const fd=openSync(path,'wx',0o600)
    created=true
    try { writeFileSync(fd,key) } finally { closeSync(fd) }
    active=true
  } catch {
    try { if(created) unlinkSync(path); rmdirSync(dir) } catch { console.error('SESSION_CLEANUP_FAILED') }
    throw Error('SESSION_CREATE_FAILED')
  }
  function cleanup() {
    if(!active) return
    active=false
    process.off('exit',cleanup)
    process.off('SIGINT',interrupt)
    process.off('SIGTERM',terminate)
    try { unlinkSync(path); rmdirSync(dir) }
    catch { console.error('SESSION_CLEANUP_FAILED') }
  }
  function interrupt(){ cleanup(); process.exit(130) }
  function terminate(){ cleanup(); process.exit(143) }
  process.once('exit',cleanup)
  process.once('SIGINT',interrupt)
  process.once('SIGTERM',terminate)
  server.once('close',cleanup)
  server.once('listening',()=>console.error('Operator key file: '+path))
  return candidate=>active && candidate===key
}
