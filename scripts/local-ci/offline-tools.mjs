import { spawnSync } from 'node:child_process'
export const commands = {
  node:['node','--version'], python:['python','--version'], uv:['uv','--version'],
  go:['go','version'], rust:['rustc','--version'], dotnet:['dotnet','--version'],
  flutter:['flutter','--version'], pnpm:['pnpm','--version'], 'docker-compose':['docker-compose','version']
}
export function version(tool, cwd, env, binary) {
  const [exe,...args] = commands[tool]
  const r = spawnSync(binary??exe,args,{cwd,env,timeout:15000,windowsHide:true,encoding:'utf8'})
  return r.status === 0 ? r.stdout.match(/\d+\.\d+(?:\.\d+)?/)?.[0] : null
}
