import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createWorker} from '../worker.mjs';
const [candidate,oracleLog,output,referenceDir]=process.argv.slice(2);
assert.ok(candidate&&oracleLog&&output,'Usage: node tests/publication_report.mjs JSON ORACLE_LOG REPORT');
const bytes=readFileSync(candidate);
const sha256=x=>createHash('sha256').update(x).digest('hex');
assert.ok(bytes.length<=16*1024*1024,'Candidate exceeds Worker body limit');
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
const evidence=referenceDir?{
  sources:Object.fromEntries(['catalogue.json','rules-module.js','calculator-module.js','trade-module.js',
    'pricing-formatter-module.js'].map(n=>[n,sha256(readFileSync(join(referenceDir,n)))])),
  items_sha256:sha256(readFileSync(join(referenceDir,'items.json'))),
  item_records:JSON.parse(readFileSync(join(referenceDir,'items.json'),'utf8')).records.length,
  item_artifact:'verified-items-'+(process.env.GITHUB_RUN_ID??'local')
}:null;
if(evidence){assert.equal(evidence.item_records,item.checks);assert.equal(item.fallback.pets+item.fallback.other,provenance.fallback);assert.equal(trade.trades,100000);}

 // Currency publication is fail-closed: schema, source oracle and conversion contract.
 assert.equal(data.schema_version,'2.1','Unsupported catalog schema');
 assert.ok(typeof data.formula_version==='string' && data.formula_version.length>0);
 for(const key of ['updated_at','checked_at','data_updated_at']){
   assert.ok(typeof data[key]==='string' && Number.isFinite(Date.parse(data[key])),key+' invalid');
   assert.ok(Date.parse(data[key])<=Date.now()+120000,key+' in future');
 }
 assert.equal(data.updated_at,data.checked_at);
 assert.ok(Date.parse(data.data_updated_at)<=Date.parse(data.checked_at));
 assert.ok(referenceDir && evidence,'Current source evidence required');
 assert.equal(data.currency.base,'Shark');
 assert.deepEqual(Object.keys(data.currency.units_per_shark).sort(),['Frost','Shark']);
 assert.equal(data.currency.units_per_shark.Shark,1);
 assert.equal(data.currency.frost_in_shark,item.anchor,'Source anchor oracle mismatch');
 assert.equal(data.currency.units_per_shark.Frost,1/item.anchor,'Source Frost rate mismatch');
 assert.equal(data.calculation.frost_total,'sum_shark_then_divide_by_frost_in_shark');
 assert.equal(data.calculation.browser_shark_total,'sum_shark_in_selection_order');
 assert.equal(data.calculation.browser_frost_total,'sum_per_item_frost_in_selection_order');
 assert.equal(data.calculation.display_rounding,'math_round_2dp_then_trim_zeros');
 assert.equal(trade.rawSumMismatch,0);
 assert.equal(trade.rawFrostMismatch,0);
 assert.equal(trade.displayMismatch,0);
 assert.equal(trade.sideDifferenceMismatch,0);
 assert.equal(trade.directionMismatch,0);
 // A code-triggered migration may update currency metadata but must not change
 // existing pet base prices, forms, demand, status or any other non-conversion fields.
 // Scheduled/manual catalog refreshes keep the existing source-price update policy.
 if(process.env.GITHUB_EVENT_NAME==='push'){
   const previous=JSON.parse(readFileSync(new URL('../values.json',import.meta.url),'utf8'));
   const sourcePets=rows=>rows.map(row=>{
     const copy={...row};
     for(const key of ['frost_value','frost_forms','frost_value_decimal','frost_forms_decimal'])delete copy[key];
     return copy;
   }).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
   assert.deepEqual(sourcePets(data.pets),sourcePets(previous.pets),'Currency migration would change protected pet data; publication refused');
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
  assert.equal(res.headers.get('X-Schema-Version'),data.schema_version,'Worker schema mismatch');
  assert.equal(res.headers.get('X-Formula-Version'),data.formula_version,'Worker formula mismatch');
  for(const header of ['X-Price-Revision','X-Metadata-Revision'])assert.match(res.headers.get(header)??'',/^[a-f0-9]{64}$/i,header);
  const tag=res.headers.get('ETag');
  assert.ok(tag);
  const conditional=await worker.fetch(new Request(req,{headers:{'X-API-Key':env.API_KEY,'If-None-Match':tag}}),env);
  assert.equal(conditional.status,304);
  assert.equal((await conditional.arrayBuffer()).byteLength,0);
  assert.equal(upstreamRequests,1,'Unchanged local memo should not reload origin');
  const result={report_version:3,verification_status:'passed',sha256:sha256(bytes),bytes:bytes.length,
    checked_at:data.checked_at??data.updated_at,source:data.source,currency:data.currency,counts:data.counts,
    price_revision:res.headers.get('X-Price-Revision'),metadata_revision:res.headers.get('X-Metadata-Revision'),
    etag:tag,schema_version:res.headers.get('X-Schema-Version'),formula_version:res.headers.get('X-Formula-Version'),
    api_version:res.headers.get('X-API-Version'),worker_version:res.headers.get('X-Worker-Version'),
    item_verification:item,trade_verification:trade,worker_body_sha256:sha256(body),provenance,
    currency_verification:{status:'passed',schema:'2.1',exact_source_rates:true,exact_candidate_worker_bytes:true,conversion_scope:'source_oracle_ordered_aggregation_and_totals_formatting',live_ui_parity:'not_verified'},
    verification_coverage:{individual_prices:'passed',trade_components:'passed',
      component_trades:trade.trades,original_ui_aggregation:'original_calculator_module_passed',
      original_ui_totals_formatting:'original_calculator_module_passed',
      original_side_difference:'original_calculator_module_passed',
      original_side_direction:'original_calculator_module_passed',
      worker_mock_origin:'passed',worker_live_authenticated:'not_run',original_ui_profit_wfl:'not_verified'},
    evidence,worker_source_sha256:sha256(readFileSync(new URL('../worker.mjs',import.meta.url))),
    scope:'Exact verified candidate bytes through repository Worker with mocked origin; not a live authenticated HTTP request',
    ui_profit_and_wfl:'not_independently_verified',run_id:process.env.GITHUB_RUN_ID??null,
    generator_commit:process.env.GITHUB_SHA??null};
  writeFileSync(output,JSON.stringify(result,null,2)+'\n');
  console.log('PUBLICATION_SHA256 '+result.sha256+' price_revision='+result.price_revision);
}finally{globalThis.fetch=originalFetch;}
