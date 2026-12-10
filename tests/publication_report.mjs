import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createWorker} from '../worker.mjs';
const [candidate,oracleLog,output]=process.argv.slice(2);
assert.ok(candidate&&oracleLog&&output,'Usage: node tests/publication_report.mjs JSON ORACLE_LOG REPORT');
const bytes=readFileSync(candidate);
const sha256=x=>createHash('sha256').update(x).digest('hex');
const data=JSON.parse(bytes.toString('utf8'));
const text=readFileSync(oracleLog,'utf8');
const getLine=(label,required=false)=>{
  const lines=text.split(/\r?\n/).filter(x=>x.startsWith(label+' '));
  if(required)assert.equal(lines.length,1,'Missing or duplicate '+label+' result');
  return lines.length?JSON.parse(lines.at(-1).slice(label.length+1)):null;
};
const item=getLine('ITEM_PARITY')??getLine('ORIGINAL_ITEM_PARITY',true);
assert.equal(item.mismatch,0);
const trade=getLine('ORIGINAL_TRADE_COMPONENTS',true);
const provenance={source:0,fallback:0,missing:0,ambiguous_records:[]};
for(const category of Object.keys(data.counts).filter(k=>k!=='total')){
  for(const entry of data[category]){
    // Normal and base are the same position for pets.
    const fields=category==='pets'?Object.values(entry.price_sources.forms):[entry.price_sources.base];
    for(const field of fields){assert.ok(['source','fallback','missing'].includes(field.status));provenance[field.status]++;}
    const ambiguous=entry.match_ambiguous||entry.loose_match_ambiguous;
    if(ambiguous){
      provenance.ambiguous_records.push({category,id:entry.id,name:entry.name,exact:entry.match_candidate_ids,loose:entry.loose_match_candidate_ids});
      assert.equal(entry.auto_name_matchable,false);
    }
    assert.equal(entry.auto_name_matchable,entry.identifiable&&entry.match_candidate_ids.length===1&&entry.loose_match_candidate_ids.length<=1);
  }
}
assert.equal(provenance.source+provenance.fallback+provenance.missing,item.checks);
assert.equal(provenance.missing,item.unknown);
assert.equal(item.unknownRecords.length,item.unknown);
if(trade){
  for(const k of ['displayMismatch','rawSumMismatch','rawFrostMismatch','sequentialBinary64TotalMismatch'])
    if(k in trade)assert.equal(trade[k],0,k);
}
const originalFetch=globalThis.fetch;
let upstreamRequests=0;
try{
  globalThis.fetch=async()=>{upstreamRequests++;return new Response(bytes,{headers:{ETag:'"audit-fixture"'}});};
  const worker=createWorker(),env={API_KEY:'ci-fixture-only'};
  const req=new Request('https://audit.invalid/values',{headers:{'X-API-Key':env.API_KEY}});
  const res=await worker.fetch(req,env);
  assert.equal(res.status,200);
  const body=Buffer.from(await res.arrayBuffer());
  assert.equal(sha256(body),sha256(bytes),'Worker did not return exact verified file bytes');
  const tag=res.headers.get('ETag');
  assert.ok(tag);
  const conditional=await worker.fetch(new Request(req,{headers:{'X-API-Key':env.API_KEY,'If-None-Match':tag}}),env);
  assert.equal(conditional.status,304);
  assert.equal((await conditional.arrayBuffer()).byteLength,0);
  assert.equal(upstreamRequests,1,'Unchanged local memo should not reload origin');
  const result={report_version:2,verification_status:'passed',sha256:sha256(bytes),bytes:bytes.length,
    checked_at:data.checked_at??data.updated_at,source:data.source,currency:data.currency,counts:data.counts,
    price_revision:res.headers.get('X-Price-Revision'),metadata_revision:res.headers.get('X-Metadata-Revision'),
    etag:tag,schema_version:res.headers.get('X-Schema-Version'),formula_version:res.headers.get('X-Formula-Version'),
    api_version:res.headers.get('X-API-Version'),worker_version:res.headers.get('X-Worker-Version'),
    item_verification:item,trade_verification:trade,worker_body_sha256:sha256(body),provenance,
    verification_coverage:{individual_prices:'passed',trade_components:'passed',
      component_trades:trade.trades,original_ui_aggregation:'not_verified',
      worker_mock_origin:'passed',worker_live_authenticated:'not_run',original_ui_profit_wfl:'not_verified'},
    scope:'Exact verified candidate bytes through repository Worker with mocked origin; not a live authenticated HTTP request',
    ui_profit_and_wfl:'not_independently_verified',run_id:process.env.GITHUB_RUN_ID??null,
    generator_commit:process.env.GITHUB_SHA??null};
  writeFileSync(output,JSON.stringify(result,null,2)+'\n');
  console.log('PUBLICATION_SHA256 '+result.sha256+' price_revision='+result.price_revision);
}finally{globalThis.fetch=originalFetch;}
