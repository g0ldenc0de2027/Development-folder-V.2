import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once,EventEmitter} from 'node:events'
import {operatorSession} from './operator-session.mjs'
import {mkdtempSync,mkdirSync,copyFileSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createInterface} from 'node:readline'
import {Script} from 'node:vm'

test('Center keeps operator credentials out of diagnostics and public responses',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'center-session-'))
  const home=join(dir,'project','local','ci','panel')
  mkdirSync(home,{recursive:true})
  const files=['center.mjs','center.html','operator-session.mjs','queue.mjs','evidence.mjs']
  if(readFileSync(join(import.meta.dirname,'center.mjs'),'utf8').includes("'./center-runtime.mjs'"))
    files.push('center-runtime.mjs')
  for(const name of files)
    copyFileSync(join(import.meta.dirname,name),join(home,name))
  const child=spawn(process.execPath,['center.mjs'],{cwd:home,windowsHide:true,
    env:{...process.env,HOME:dir,USERPROFILE:dir,GIT_CEILING_DIRECTORIES:dir}})
  const done=once(child,'close')
  t.after(async()=>{
    child.kill()
    await done
    rmSync(dir,{recursive:true,force:true})
  })
  let diagnostics=''
  child.stderr.on('data',chunk=>{diagnostics+=chunk})
  const lines=createInterface({input:child.stdout})
  const [origin]=await once(lines,'line',{signal:AbortSignal.timeout(15000)})
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  const folder=readdirSync(dir).find(name=>name.startsWith('.df-local-ci-'))
  const key=readFileSync(join(dir,folder,'operator.key'),'utf8')
  const page=await fetch(origin)
  const html=await page.text()
  const nonce=html.match(/nonce="([a-f0-9]+)"/)[1]
  assert.ok(page.headers.get('content-security-policy').includes('nonce-'+nonce))
  assert.ok(!(await (await fetch(origin)).text()).includes(nonce))
  assert.ok(![html,JSON.stringify([...page.headers]),diagnostics,origin].some(value=>value.includes(key)))
  const probe=token=>fetch(origin+'/unknown',{method:'POST',headers:{origin,'x-local':token}})
  assert.equal((await probe(nonce)).status,403)
  assert.equal((await probe(key)).status,409)
})

test('Closing a session revokes the key and a restart rotates it',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rotate-session-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const server=new EventEmitter()
  let previous=''
  for(let i=0;i<2;i++){
    const accept=operatorSession(server,dir)
    const key=readFileSync(join(dir,readdirSync(dir)[0],'operator.key'),'utf8')
    assert.ok(accept(key)&&!accept(previous))
    server.emit('close')
    assert.ok(!accept(key))
    assert.deepEqual(readdirSync(dir),[])
    previous=key
  }
})

test('Both login forms compile and send credentials only after operator entry',()=>{
  for(const name of ['studio','center']){
    const html=readFileSync(join(import.meta.dirname,name+'.html'),'utf8')
    const source=html.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)[1]
    const elements=new Map()
    const get=id=>{
      if(!elements.has(id)) elements.set(id,{
        showModal(){this.open=true},close(){this.open=false},focus(){},setAttribute(){},
        append(){},replaceChildren(){},children:[]
      })
      return elements.get(id)
    }
    const requests=[]
    const document={documentElement:{},getElementById:get,querySelector:s=>get(s.replace(/^#/,'')),querySelectorAll:()=>[],createElement:get}
    new Script(source).runInNewContext({document,setInterval(){},fetch(url,options){
      requests.push(options.headers)
      throw Error('offline')
    }})
    assert.equal(requests.length,0)
    for(const value of ['a'.repeat(64),'b'.repeat(64)]){
      get('credential').value=value
      get('connect').onsubmit({preventDefault(){}})
      assert.equal(get('credential').value,'')
      assert.ok(get('login').open)
      assert.equal(requests.at(-1)[name==='studio'?'x-studio':'X-Local'],value)
    }
    assert.equal(requests.length,2)
    assert.match(html,/type="password"/)
    assert.match(source,/operatorKey=field\.value/)
    assert.match(source,/field\.value=''/)
    assert.doesNotMatch(source,/localStorage|sessionStorage|NONCE_TOKEN|__NONCE__/)
  }
})
