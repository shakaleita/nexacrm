const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer } = require('node:net');
async function freePort() {
  const srv = createServer();
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  await new Promise(resolve => srv.close(resolve));
  return port;
}
async function start() {
  const dir = mkdtempSync(join(tmpdir(), 'portfolio-api-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], { cwd: join(__dirname, '..'), env: {...process.env, PORT: String(port), DB_FILE: join(dir, 'test.db')}, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i=0; i<80; i++) {
    if (child.exitCode !== null) throw Error('Server terminated early');
    try { const r=await fetch(base + '/api/companies'); if(r.ok) return {child,dir,base}; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  child.kill(); rmSync(dir, {recursive:true,force:true});
  throw Error('Timed out waiting for application');
}
async function json(base,path,method='GET',data) {
 const r=await fetch(base+path,{method,headers:{'content-type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});
 return [r.status,await r.json()];
}
test('real API: create, list, and reject invalid input', async t => {
 const {child,dir,base}=await start();
 t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})});
 const [badStatus]=await json(base,'/api/companies','POST',{});
 assert.equal(badStatus,400);
 const [createStatus]=await json(base,'/api/companies','POST',{"name": "Aperture Labs", "industry": "Design"});
 assert.equal(createStatus,200);
 const [listStatus,items]=await json(base,'/api/companies');
 assert.equal(listStatus,200);assert.equal(items.length,1);
 const [secondStatus]=await json(base,'/api/contacts','POST',{"name": "Ada Lovelace", "email": "ada@example.com"});
 assert.equal(secondStatus,200);
 const [,secondItems]=await json(base,'/api/contacts');
 assert.equal(secondItems.length,1);
});


test('CSV export endpoint: documented, read-only, safely cached', async t => {
  const {child,dir,base}=await start();
  t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})});
  const response=await fetch(base+'/api/export/companies.csv');
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/text\/csv/i);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const contents=await response.text();
  assert.ok(contents.includes('"id"'));
});

test('workflow history captures one transition and ignores no-op updates', async t=>{
  const {child,dir,base}=await start();
  t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})});
  assert.equal((await json(base,"/api/deals","POST",{"title":"Audit Deal","value":1200}))[0],200);
  assert.equal((await json(base,"/api/deals/1","PATCH",{"stage":"qualified"}))[0],200);
  let [status,events]=await json(base,'/api/deals/1/history');
  assert.equal(status,200);
  assert.equal(events.length,1);
  assert.equal(events[0].new_value,"qualified");
  assert.equal((await json(base,"/api/deals/1",'PATCH',{"stage":"qualified"}))[0],200);
  const [,eventsAfterNoop]=await json(base,'/api/deals/1/history');
  assert.equal(eventsAfterNoop.length,1);

  assert.equal((await json(base,'/api/deals/999999/history'))[0],404);
});


test('bulk deal stages: rollback on conflict, no partial history, successful retry',async t=>{
 const {child,dir,base}=await start();
 t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})});
 for(const title of ['Alpha','Beta'])assert.equal((await json(base,'/api/deals','POST',{title}))[0],200);
 const a={id:1,expected_stage:'new',stage:'qualified'},b={id:2,expected_stage:'new',stage:'proposal'};
 assert.equal((await json(base,'/api/deals/batch-stage','POST',{changes:[a,{...b,expected_stage:'lost'}]}))[0],409);
 assert.equal((await json(base,'/api/deals/1/history'))[1].length,0);
 assert.ok((await json(base,'/api/deals'))[1].every(d=>d.stage==='new'));
 assert.equal((await json(base,'/api/deals/batch-stage','POST',{changes:[a,a]}))[0],400);
 const [status,result]=await json(base,'/api/deals/batch-stage','POST',{changes:[a,b]});
 assert.equal(status,200);assert.deepEqual(result,{processed:2,changed:2});
 assert.equal((await json(base,'/api/deals/1/history'))[1].length,1);
 assert.equal((await json(base,'/api/deals/2/history'))[1].length,1);
 assert.equal((await json(base,'/api/deals/batch-stage','POST',{changes:[a,b]}))[0],409);
 assert.equal((await json(base,'/api/deals/1/history'))[1].length,1);
});
