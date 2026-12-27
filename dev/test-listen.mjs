import assert from 'node:assert/strict'
import {apply} from '../index.js'
import {createServer} from 'node:http'
let route
apply({effect:f=>f(),webServer:{register:r=>{route=r}}})
const server=createServer(route.handler)
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const url=`http://127.0.0.1:${server.address().port}${route.path}`
const send=(body,headers={})=>fetch(url,{method:'POST',body,headers:{'Content-Type':'application/octet-stream','X-Voice-Card':'listen',...headers}})
try {
 assert.equal((await fetch(url)).status,405)
 assert.equal((await send(Buffer.alloc(12))).status,400)
 assert.equal((await send(Buffer.alloc(96000),{Origin:'https://example.org'})).status,403)
 if(process.argv.includes('--sample')){
  const fs=await import('node:fs'),os=await import('node:os')
  const audio=fs.readFileSync(os.tmpdir()+'/vc-listen-test16k.wav').subarray(44)
  const r=await send(Buffer.concat([audio,Buffer.alloc(9600)])); const data=await r.json();console.log(r.status,data);assert.ok(r.ok&&data.tone)
 }
 console.log('listen OK')
} finally {server.close()}
