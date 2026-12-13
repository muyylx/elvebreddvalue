import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createWorker} from '../worker.mjs';

const clone=x=>JSON.parse(JSON.stringify(x));
const source=JSON.parse(readFileSync(process.env.CANDIDATE_JSON||'values.json','utf8'));
const categories=Object.keys(source.counts).filter(k=>k!=='total');
function sharkFixture(data){
  if(data.schema_version==='3.0')return data;
  const shark=clone(data);
  shark.schema_version='3.0';
  shark.currency={base:'Shark',units_per_shark:{Shark:1}};
  for(const key of Object.keys(shark.calculation??{}))if(/frost/i.test(key))delete shark.calculation[key];
  for(const cat of categories){
    for(const row of shark[cat]){
      for(const key of Object.keys(row))if(key.startsWith('frost_'))delete row[key];
    }
  }
  return shark;
}
function legacyFixture(data){
  if(data.schema_version==='2.1')return clone(data);
  const legacy=clone(data),dragon=legacy.pets.find(x=>x.name==='Frost Dragon'&&!x.hidden);
  const rate=dragon.forms.FR;
  legacy.schema_version='2.1';
  legacy.currency={base:'Shark',units_per_shark:{Shark:1,Frost:1/rate},frost_in_shark:rate,frost_reference_id:dragon.id};
  for(const cat of categories){
    for(const row of legacy[cat]){
      row.frost_value=row.base_value===null?null:row.base_value/rate;
      if(row.forms)row.frost_forms=Object.fromEntries(Object.entries(row.forms).map(([form,value])=>[form,value/rate]));
    }
  }
  return legacy;
}
const fixture=sharkFixture(source);
const legacyKey="last-good",sharkKey="last-good:shark-v3";
const stamp=(data,ms=Date.now())=>{const t=new Date(ms).toISOString();data.updated_at=t;data.checked_at=t;data.data_updated_at=t;return data;};
const req=(headers={},method='GET',path='/values')=>new Request('https://example.invalid'+path,{method,headers:{'X-API-Key':'test-only',...headers}});
function kv(){
  const records=new Map();
  let failWrite=false;
  return {
    async getWithMetadata(key=sharkKey){return records.get(key)??{value:null,metadata:null};},
    async put(key,bytes,opts){if(failWrite)throw new Error('KV_WRITE_FAILURE');records.set(key,{value:bytes.slice().buffer,metadata:clone(opts.metadata)});},
    fail(){failWrite=true;},
    corrupt(key=sharkKey){const bytes=new Uint8Array(records.get(key).value);bytes[0]^=1;},
    inspect(key=sharkKey){return records.get(key)?.metadata;},
    age(ms,key=sharkKey){records.get(key).metadata.fetched_at=new Date(Date.now()-ms).toISOString();}
  };
}
async function cron(w,env){let task;await w.scheduled({},env,{waitUntil(p){task=p;}});await task;}
test('real catalogue, conditional requests, revision stability, validation, fallback and rollback',async()=>{
  let d=stamp(clone(fixture)),mode='ok',calls=0,upstreamTag='"up1"',conditionalSeen=false;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    calls++;
    if(mode==='down')return new Response('down',{status:503});
    if(mode==='304'&&options.headers['If-None-Match']===upstreamTag){conditionalSeen=true;return new Response(null,{status:304});}
    return new Response(JSON.stringify(d),{headers:{ETag:upstreamTag,'Content-Type':'application/json'}});
  };
  try{
    const env={API_KEY:'test-only',VALUES_BACKUP:kv()},w=createWorker();
    await cron(w,env);
    const before=calls;
    const a=await w.fetch(req(),env);
    assert.equal(a.status,200);assert.equal(a.headers.get('X-Record-Count'),String(d.counts.total));
    assert.equal(a.headers.get('X-Data-Status'),'fresh');assert.equal(a.headers.get('X-Schema-Version'),'3.0');
    assert.equal((await a.json()).counts.total,d.counts.total);
    assert.equal(calls,before,'fresh backup must avoid upstream request');
    const tag=a.headers.get('ETag'),pr=a.headers.get('X-Price-Revision'),mr=a.headers.get('X-Metadata-Revision');
    assert.ok(tag&&pr&&mr);
    const b=await w.fetch(req({'If-None-Match':tag}),env);assert.equal(b.status,304);assert.equal(await b.text(),'');
    assert.equal((await w.fetch(new Request('https://example.invalid/values'),env)).status,401);
    assert.equal((await w.fetch(req({},'OPTIONS'),env)).status,204);
    assert.equal((await w.fetch(req({},'POST'),env)).status,405);
    mode='304';await cron(w,env);assert.ok(conditionalSeen);
    mode='ok';d.updated_at=d.checked_at=new Date(Date.now()+1000).toISOString();upstreamTag='"up2"';await cron(w,env);
    const c=await w.fetch(req({'If-None-Match':tag}),env);assert.equal(c.status,304);assert.equal(c.headers.get('X-Data-Checked-At'),d.checked_at);assert.equal(c.headers.get('X-Price-Revision'),pr);
    const good=clone(d);
    const invalidRate=clone(good);
    invalidRate.currency.units_per_shark.Frost=1/327;
    d=invalidRate;await assert.rejects(cron(w,env),/INVALID_SCHEMA/);
    d=clone(good);d.food[0].frost_value=null;await assert.rejects(cron(w,env),/INVALID_SCHEMA/);
    d=clone(good);d.pets[0].forms.R=null;await assert.rejects(cron(w,env),/INVALID_SCHEMA/);
    d=clone(good);d.pets[0].forms.Normal+=1;await assert.rejects(cron(w,env),/INVALID_SCHEMA/);d=good;
    // Duplicate an ID across categories without changing numeric data.
    const bad=clone(good);bad.food[0].id=bad.pets[0].id;d=bad;await assert.rejects(cron(w,env),/INVALID_SCHEMA/);d=good;
    // Older, otherwise valid snapshot is not served or written.
    d=stamp(clone(good),Date.now()-10000);await assert.rejects(cron(w,env),/SOURCE_ROLLBACK/);d=good;
    // New process with expired fetch age attempts upstream, then uses reserve.
    env.VALUES_BACKUP.age(7*60000);mode='down';
    const stale=await createWorker().fetch(req(),env);assert.equal(stale.status,200);assert.equal(stale.headers.get('X-Data-Status'),'stale');
    const staleConditional=await createWorker().fetch(req({'If-None-Match':stale.headers.get('ETag')}),env);
    assert.equal(staleConditional.status,304);
    assert.equal(staleConditional.headers.get('X-Data-Status'),'stale');
    assert.equal(staleConditional.headers.get('X-Data-Checked-At'),stale.headers.get('X-Data-Checked-At'));
    assert.equal(await staleConditional.text(),'');
    assert.equal(JSON.parse(new TextDecoder().decode((await env.VALUES_BACKUP.getWithMetadata()).value)).checked_at,good.checked_at);
    // No backup and no source: fail closed.
    assert.equal((await createWorker().fetch(req(),{API_KEY:'test-only',VALUES_BACKUP:kv()})).status,502);
    // Old backup itself is not eligible after the maximum verification age.
    mode='ok';d=stamp(clone(good),Date.now()-25*3600000);const old={API_KEY:'test-only',VALUES_BACKUP:kv()};await cron(createWorker(),old);mode='down';
    const expired=await createWorker().fetch(req(),old);assert.equal(expired.status,503);assert.equal(expired.headers.get('X-Data-Status'),'expired');
  }finally{globalThis.fetch=originalFetch;}
});

test('Shark-only data supersedes legacy and remains selected across isolates',async()=>{
  const originalFetch=globalThis.fetch,backup=kv(),env={API_KEY:'test-only',VALUES_BACKUP:backup};
  const worker=createWorker();
  const legacy=stamp(legacyFixture(source),Date.now()-2000);
  const shark=stamp(clone(fixture),Date.now()-1000);
  let body=legacy;
  globalThis.fetch=async()=>new Response(JSON.stringify(body));
  try{
    await cron(worker,env);
    assert.equal(backup.inspect(legacyKey).schema_version,'2.1');
    assert.equal(backup.inspect(sharkKey),undefined);
    const before=await worker.fetch(req(),env);
    assert.equal(before.headers.get('X-Schema-Version'),'2.1');
    assert.ok((await before.json()).currency.units_per_shark.Frost);

    body=shark;await cron(worker,env);
    const after=await worker.fetch(req(),env);
    assert.equal(after.headers.get('X-Schema-Version'),'3.0');
    assert.notEqual(after.headers.get('ETag'),before.headers.get('ETag'));
    assert.deepEqual((await after.json()).currency,{base:'Shark',units_per_shark:{Shark:1}});
    assert.equal(backup.inspect(sharkKey).schema_version,'3.0');
    assert.equal(backup.inspect(legacyKey).schema_version,'2.1');

    body=stamp(clone(legacy),Date.now());
    await assert.rejects(cron(worker,env),/SOURCE_ROLLBACK/);
    backup.age(7*60000,sharkKey);
    const cold=await createWorker().fetch(req(),env);
    assert.equal(cold.headers.get('X-Schema-Version'),'3.0');
    assert.equal(cold.headers.get('X-Data-Status'),'stale');
    assert.deepEqual((await cold.json()).currency,{base:'Shark',units_per_shark:{Shark:1}});

    backup.corrupt(sharkKey);
    const invalid=await createWorker().fetch(req(),env);
    assert.equal(invalid.status,502);
    assert.equal((await invalid.json()).code,'SOURCE_ROLLBACK');

    // The first KV read can miss the new key during propagation. Once a
    // refresh detects it, a legacy snapshot already read by this request
    // cannot be used as the error fallback.
    backup.age(7*60000,legacyKey);
    let sharkReads=0;
    const delayedBackup={...backup,async getWithMetadata(key){
      if(key===sharkKey&&++sharkReads===1)return {value:null,metadata:null};
      return backup.getWithMetadata(key);
    }};
    const catchup=await createWorker().fetch(req(),{...env,VALUES_BACKUP:delayedBackup});
    assert.equal(catchup.status,502);
    assert.equal((await catchup.json()).code,'SOURCE_ROLLBACK');
  }finally{globalThis.fetch=originalFetch;}
});

test('scheduled refresh coalesces cold readers and cron in one isolate',async()=>{
  const d=stamp(clone(fixture)),backup=kv(),env={API_KEY:'test-only',VALUES_BACKUP:backup};
  const w=createWorker(),originalFetch=globalThis.fetch;
  let release,entered,calls=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{entered=resolve;});
  globalThis.fetch=async()=>{calls++;entered();await gate;return new Response(JSON.stringify(d),{headers:{ETag:'"concurrent"'}});};
  try{
    const scheduled=cron(w,env);
    await started;
    const secondCron=cron(w,env);
    const readers=[w.fetch(req(),env),w.fetch(req(),env)];
    release();
    const results=await Promise.all([scheduled,secondCron,...readers]);
    assert.equal(calls,1);
    for(const res of results.slice(2)){assert.equal(res.status,200);assert.equal(await res.text(),JSON.stringify(d));}
    assert.equal(new TextDecoder().decode((await backup.getWithMetadata()).value),JSON.stringify(d));
  }finally{release();globalThis.fetch=originalFetch;}
});

test('canonical revisions ignore object key order; metadata changes alter only metadata revision',async()=>{
  let d=stamp(clone(fixture)),originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response(JSON.stringify(d),{headers:{ETag:'"order"'}});
  const env={API_KEY:'test-only',VALUES_BACKUP:kv()},w=createWorker();
  const reorder=x=>Array.isArray(x)?x.map(reorder):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).reverse().map(k=>[k,reorder(x[k])])):x;
  try{
    await cron(w,env);const a=await w.fetch(req(),env),tag=a.headers.get('ETag'),pr=a.headers.get('X-Price-Revision');
    d=reorder(d);await cron(w,env);const b=await w.fetch(req({'If-None-Match':tag}),env);
    assert.equal(b.status,304);assert.equal(b.headers.get('X-Price-Revision'),pr);
    d.food[0].name+=' TEST';d.updated_at=d.checked_at=d.data_updated_at=new Date(Date.now()+1000).toISOString();
    await cron(w,env);const c=await w.fetch(req({'If-None-Match':tag}),env);
    assert.equal(c.status,200);assert.equal(c.headers.get('X-Price-Revision'),pr);assert.notEqual(c.headers.get('ETag'),tag);
  }finally{globalThis.fetch=originalFetch;}
});
test('corrupt KV body is rejected, fresh data survives failed KV write, failed source backs off',async()=>{
  let d=stamp(clone(fixture)),down=false,calls=0;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>{calls++;return down?new Response('down',{status:503}):new Response(JSON.stringify(d));};
  const backup=kv(),env={API_KEY:'test-only',VALUES_BACKUP:backup},w=createWorker();
  try{
    await cron(w,env);assert.equal(backup.inspect().cache_format,3);
    const old=backup.inspect().checked_at;
    backup.fail();d.updated_at=d.checked_at=d.data_updated_at=new Date(Date.now()+1000).toISOString();
    await cron(w,env);const fresh=await w.fetch(req(),env);
    assert.equal(fresh.status,200);assert.equal(fresh.headers.get('X-Data-Checked-At'),d.checked_at);
    assert.equal(backup.inspect().checked_at,old);
    backup.corrupt();down=true;
    const cold=createWorker();assert.equal((await cold.fetch(req(),env)).status,502);
    const before=calls;assert.equal((await cold.fetch(req(),env)).status,502);assert.equal(calls,before,'cooldown prevents repeated upstream failures');
  }finally{globalThis.fetch=originalFetch;}
});
