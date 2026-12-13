// Versioned, read-only valuation API. No keys or account identifiers in source.
const CONFIG = {repo:"elvebreddvalue", apiVersion:"1.0.1", workerVersion:"1.3.0"};
const CATS = ["pets","food","accessories","gifts","eggs","strollers","vehicles","toys","stickers","other"];
const FORMS = ["Normal","R","F","FR","N","NR","NF","NFR","M","MR","MF","MFR"];
const PATHS = new Set(["/","/values","/v1/values","/v2/values","/values.json"]);
const LIMIT = 16*1024*1024, POLL_MS=6*60*1000, CHECK_FRESH_MS=3*3600*1000, MAX_AGE_MS=24*3600*1000;
const LEGACY_SCHEMA = "2.1", SHARK_SCHEMA = "3.0";
const LEGACY_KEY = "last-good", SHARK_KEY = "last-good:shark-v3";
const H = {"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, OPTIONS","Access-Control-Allow-Headers":"Authorization, X-API-Key, If-None-Match","Access-Control-Expose-Headers":"ETag, X-Data-Fetched-At, X-Record-Count, X-Response-Time-Ms, X-API-Version, X-Worker-Version, X-Source-Updated-At, X-Data-Status, X-Data-Checked-At, X-Data-Updated-At, X-Data-Age-Seconds, X-Backup-Age-Seconds, X-Price-Revision, X-Metadata-Revision, X-Schema-Version, X-Formula-Version","X-API-Version":CONFIG.apiVersion,"X-Worker-Version":CONFIG.workerVersion};
const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{...H,...headers}});
const price=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0;
const near=(a,b)=>price(a)&&price(b)&&(a===b||Math.abs(a-b)<=Math.max(Math.abs(a),Math.abs(b))*1e-13);
const decimal=(v)=>typeof v==="string"&&v.length<=128&&/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v)&&price(Number(v));
const equal=(a,b)=>{if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;};
const alternateCurrencyKey=/(?:^|_)(?:frost|baseless|ride_potion)(?:$|_)/i;
function hasAlternateCurrency(value){
  if(!value||typeof value!=="object")return false;
  if(Array.isArray(value))return value.some(hasAlternateCurrency);
  return Object.entries(value).some(([key,child])=>alternateCurrencyKey.test(key)||hasAlternateCurrency(child));
}
const onlyShark=value=>value?.meta?.schema_version===SHARK_SCHEMA;
function validate(d){
  if(!d||typeof d!=="object"||!d.counts||!d.currency)return false;
  const checked=Date.parse(d.checked_at??d.updated_at),updated=Date.parse(d.updated_at),changed=Date.parse(d.data_updated_at??d.updated_at);
  if(![checked,updated,changed].every(Number.isFinite)||checked!==updated||changed>checked||checked>Date.now()+120000)return false;
  const sharkOnly=d.schema_version===SHARK_SCHEMA,c=d.currency,r=c.units_per_shark;
  if(c.base!=="Shark"||r?.Shark!==1)return false;
  if(sharkOnly){
    if(Object.keys(c).length!==2||Object.keys(r).length!==1||hasAlternateCurrency(d))return false;
  }else if(d.schema_version!==LEGACY_SCHEMA||!price(r.Frost)||r.Frost<=0||
    !price(c.frost_in_shark)||c.frost_in_shark<1||Math.abs(c.frost_in_shark*r.Frost-1)>1e-8)return false;
  if(!Number.isSafeInteger(d.counts.total)||d.counts.total<=0||Object.keys(d.counts).length!==CATS.length+1||Object.keys(d.counts).some(k=>k!=="total"&&!CATS.includes(k)))return false;
  const seen=new Set();let total=0,reference=null;
  const legacyConversion=(a,b,dec,meta)=>{
    if(a===null||b===null)return a===null&&b===null&&(dec===undefined||dec===null);
    if(!price(a)||!price(b))return false;
    const expected=a/c.frost_in_shark;
    if(b!==expected)return false;
    if(dec!==undefined&&(!decimal(dec)||!near(Number(dec),expected)))return false;
    if(meta?.source_decimal!==undefined&&(!decimal(meta.source_decimal)||!near(Number(meta.source_decimal),a)))return false;
    return true;
  };
  const validSourceDecimal=(value,meta)=>meta?.source_decimal===undefined||
    (decimal(meta.source_decimal)&&Number(meta.source_decimal)===value);
  for(const k of CATS){
    const rows=d[k],n=d.counts[k];if(!Array.isArray(rows)||!Number.isSafeInteger(n)||n<=0||rows.length!==n)return false;
    total+=n;
    for(const x of rows){
      if(!x||typeof x.name!=="string"||!x.name.trim()||seen.has(x.id)||x.price_unit!=="Shark")return false;
      if(!Number.isSafeInteger(x.id)||x.id<0)return false;
      seen.add(x.id);
      if(!price(x.base_value)&&!(k!=="pets"&&x.base_value===null))return false;
      if(sharkOnly?!validSourceDecimal(x.base_value,x.price_sources?.base):
        !legacyConversion(x.base_value,x.frost_value,x.frost_value_decimal,x.price_sources?.base))return false;
      if(k==="pets"){
        if(!x.forms||Object.keys(x.forms).length!==FORMS.length||x.forms.Normal!==x.base_value)return false;
        if(!sharkOnly&&(!x.frost_forms||Object.keys(x.frost_forms).length!==FORMS.length||
          x.frost_forms.Normal!==x.frost_value))return false;
        for(const f of FORMS){
          if(!price(x.forms[f]))return false;
          if(sharkOnly?!validSourceDecimal(x.forms[f],x.price_sources?.forms?.[f]):
            !legacyConversion(x.forms[f],x.frost_forms[f],x.frost_forms_decimal?.[f],x.price_sources?.forms?.[f]))return false;
          if(x.exact_forms_decimal!==undefined&&(!decimal(x.exact_forms_decimal?.[f])||!near(Number(x.exact_forms_decimal[f]),x.forms[f])))return false;
        }
        if(!sharkOnly&&x.frost_forms_decimal!==undefined&&Object.keys(x.frost_forms_decimal).length!==FORMS.length)return false;
        if(!sharkOnly&&x.id===c.frost_reference_id)reference=x;
      }
    }
  }
  if(!sharkOnly&&(!reference||reference.name!=="Frost Dragon"||reference.hidden||reference.forms.FR!==c.frost_in_shark))return false;
  return total===d.counts.total;
}
const digest=async(bytes)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
// Sort object keys, preserving array order (catalogue order is meaningful).
const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const hex=value=>digest(new TextEncoder().encode(canonical(value)));
const PRICE_FIELDS=new Set(["base_value","forms","frost_value","frost_forms","frost_value_decimal","frost_forms_decimal","exact_forms_decimal"]);
async function prepare(bytes,fetchedAt,upstreamEtag){
  bytes=new Uint8Array(bytes);
  if(bytes.byteLength>LIMIT)throw new Error("SOURCE_TOO_LARGE");
  let d;try{d=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw new Error("INVALID_JSON");}
  if(!validate(d))throw new Error("INVALID_SCHEMA");
  const {updated_at,checked_at,data_updated_at,...semantic}=d;
  const metadata={},prices={currency:{rates:d.currency.units_per_shark,anchor:d.currency.frost_in_shark,source_decimal:d.currency.frost_price_source?.source_decimal}};
  for(const [k,v] of Object.entries(semantic)){
    if(k==="currency"){metadata[k]=Object.fromEntries(Object.entries(v).filter(([key])=>!["units_per_shark","frost_in_shark"].includes(key)));continue;}
    if(!CATS.includes(k)){metadata[k]=v;continue;}
    metadata[k]=v.map(x=>Object.fromEntries(Object.entries(x).filter(([key])=>!PRICE_FIELDS.has(key))));
    prices[k]=v.map(x=>({id:x.id,...Object.fromEntries(Object.entries(x).filter(([key])=>PRICE_FIELDS.has(key))),source_decimal:x.price_sources?.base?.source_decimal,form_source_decimals:x.price_sources?.forms?Object.fromEntries(Object.entries(x.price_sources.forms).filter(([,m])=>m.source_decimal!==undefined).map(([f,m])=>[f,m.source_decimal])):undefined}));
  }
  const [pr,mr,bodyHash]=await Promise.all([hex(prices),hex(metadata),digest(bytes)]);
  return {bytes,meta:{cache_format:3,body_sha256:bodyHash,updated_at,checked_at:checked_at??updated_at,data_updated_at:data_updated_at??updated_at,count:d.counts.total,fetched_at:fetchedAt,upstream_etag:upstreamEtag??null,price_revision:pr,metadata_revision:mr,etag:'W/"'+pr+"-"+mr+'"',schema_version:d.schema_version??"1",formula_version:d.formula_version??"legacy",source_version:d.source?.version??null}};
}
async function restore(bytes,meta){
  // Every KV read outside the short in-memory window checks exact bytes.
  // Legacy v2 envelopes are fully revalidated once; malformed v3 is rejected.
  if(meta?.cache_format!==3)return null;
  const validDigest=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
  if(!validDigest(meta.body_sha256)||!validDigest(meta.price_revision)||!validDigest(meta.metadata_revision)||
    meta.etag!=='W/"'+meta.price_revision+"-"+meta.metadata_revision+'"'||
    !Number.isSafeInteger(meta.count)||meta.count<=0||
    ![meta.fetched_at,meta.checked_at,meta.updated_at,meta.data_updated_at].every(v=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&Date.parse(v)<=Date.now()+120000)||
    Date.parse(meta.updated_at)!==Date.parse(meta.checked_at)||Date.parse(meta.data_updated_at)>Date.parse(meta.checked_at)||
    ![LEGACY_SCHEMA,SHARK_SCHEMA].includes(meta.schema_version)||typeof meta.formula_version!=="string"||
    !bytes||bytes.byteLength===0||bytes.byteLength>LIMIT)return null;
  const body=new Uint8Array(bytes);
  if(await digest(body)!==meta.body_sha256)throw new Error("BACKUP_DIGEST_MISMATCH");
  return {bytes:body,meta};
}
function age(meta,now=Date.now()){return Math.max(0,now-Date.parse(meta.checked_at));}
function fetchedAge(meta,now=Date.now()){return Math.max(0,now-Date.parse(meta.fetched_at));}
function rollback(next,prev){
  if(!prev)return false;
  if(onlyShark(prev)&&!onlyShark(next))return true;
  const a=Date.parse(next.meta.checked_at),b=Date.parse(prev.meta.checked_at);
  return a<b||(a===b&&next.meta.etag!==prev.meta.etag)||
    (Number.isSafeInteger(next.meta.source_version)&&Number.isSafeInteger(prev.meta.source_version)&&next.meta.source_version<prev.meta.source_version);
}
function etagMatches(header,etag){return !!header&&header.split(",").some(v=>{v=v.trim();return v==="*"||v.replace(/^W\//,"")===etag.replace(/^W\//,"");});}
async function readSource(url,accept,prior,conditional){
  const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),5000);
  try{
    const headers={Accept:accept,"Cache-Control":"no-cache","User-Agent":"valuation-worker"};
    if(conditional&&prior?.meta.upstream_etag)headers["If-None-Match"]=prior.meta.upstream_etag;
    const r=await fetch(url,{signal:ac.signal,redirect:"follow",cf:{cacheTtl:0,cacheEverything:false},headers});
    if(r.status===304&&conditional&&prior?.meta.upstream_etag)return {bytes:prior.bytes,meta:{...prior.meta,fetched_at:new Date().toISOString()}};
    if(!r.ok)throw new Error("SOURCE_HTTP_"+r.status);
    if(Number(r.headers.get("Content-Length"))>LIMIT||!r.body)throw new Error("SOURCE_TOO_LARGE_OR_MISSING");
    const reader=r.body.getReader(),chunks=[];let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>LIMIT){await reader.cancel();throw new Error("SOURCE_TOO_LARGE");}chunks.push(value);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    return await prepare(bytes,new Date().toISOString(),conditional?r.headers.get("ETag"):null);
  }catch(e){if(ac.signal.aborted)throw new Error("SOURCE_TIMEOUT");throw e;}finally{clearTimeout(timer);}
}
function output(req,current,status,start){
  const m=current.meta,headers={...H,ETag:m.etag,"X-Price-Revision":m.price_revision,"X-Metadata-Revision":m.metadata_revision,"X-Schema-Version":m.schema_version,"X-Formula-Version":m.formula_version,"X-Data-Fetched-At":m.fetched_at,"X-Source-Updated-At":m.updated_at,"X-Data-Checked-At":m.checked_at,"X-Data-Updated-At":m.data_updated_at,"X-Data-Age-Seconds":String(Math.floor(age(m)/1000)),"X-Backup-Age-Seconds":String(Math.floor(fetchedAge(m)/1000)),"X-Record-Count":String(m.count),"X-Data-Status":status,"X-Response-Time-Ms":String(Math.round(performance.now()-start))};
  return etagMatches(req.headers.get("If-None-Match"),m.etag)?new Response(null,{status:304,headers}):new Response(current.bytes,{status:200,headers});
}
export function createWorker(){
  let memo=null,readAt=0,pending=null,pendingScheduled=null,failures=0,retryAt=0,lastFailure=null;
  let sharkOnly=false;
  function selectShark(){
    sharkOnly=true;
    if(!onlyShark(memo))memo=null;
  }
  async function stored(env,force=false){
    if(!force&&memo&&Date.now()-readAt<30000)return memo;
    if(env.VALUES_BACKUP){
      try{
        const shark=await env.VALUES_BACKUP.getWithMetadata(SHARK_KEY,{type:"arrayBuffer"});
        const hasShark=shark.value!=null||shark.metadata!=null;
        if(hasShark)selectShark();
        const old=hasShark||sharkOnly?shark:
          await env.VALUES_BACKUP.getWithMetadata(LEGACY_KEY,{type:"arrayBuffer"});
        if(old.value&&old.metadata&&Number.isFinite(Date.parse(old.metadata.fetched_at))){
          const saved=await restore(old.value,old.metadata)??(old.metadata.cache_format===2?await prepare(old.value,old.metadata.fetched_at,old.metadata.upstream_etag):null);
          if(!saved||(sharkOnly&&!onlyShark(saved)))throw new Error("INVALID_BACKUP_METADATA");
          if(onlyShark(saved))selectShark();
          if(!rollback(saved,memo)&&(!memo||Date.parse(saved.meta.checked_at)>Date.parse(memo.meta.checked_at)||Date.parse(saved.meta.fetched_at)>=Date.parse(memo.meta.fetched_at)))memo=saved;
        }
      }catch(e){console.warn("Backup read failed",String(e?.message||e).slice(0,120));}
    }
    readAt=Date.now();return memo;
  }
  async function refresh(env,persist){
    const prior=await stored(env,true);
    let result,last;
    for(const [url,accept,conditional] of [
      ["https://raw.githubusercontent.com/muyylx/"+CONFIG.repo+"/main/values.json","application/json",true],
      ["https://api.github.com/repos/muyylx/"+CONFIG.repo+"/contents/values.json?ref=main","application/vnd.github.raw+json",false]
    ]){
      try{const x=await readSource(url,accept,prior,conditional);if((sharkOnly&&!onlyShark(x))||rollback(x,prior)||rollback(x,memo))throw new Error("SOURCE_ROLLBACK");result=x;break;}
      catch(e){last=e;}
    }
    if(!result)throw last??new Error("SOURCE_NETWORK_ERROR");
    if(rollback(result,memo))throw new Error("SOURCE_ROLLBACK");
    if(onlyShark(result))selectShark();
    // Publish a valid fresh result in memory even if persistence fails.
    memo=result;readAt=Date.now();failures=0;retryAt=0;lastFailure=null;
    if(persist&&env.VALUES_BACKUP){
      try{
        // A final read catches visible newer generations. KV is eventually
        // consistent; this is not a cross-isolate compare-and-swap.
        const visible=await stored(env,true);
        if((sharkOnly&&!onlyShark(result))||rollback(result,visible))throw new Error("SOURCE_ROLLBACK");
        await env.VALUES_BACKUP.put(onlyShark(result)?SHARK_KEY:LEGACY_KEY,result.bytes,{metadata:result.meta});
      }catch(e){console.warn("Backup write failed",String(e?.message||e).slice(0,120));}
    }
    if(!memo)throw new Error("SOURCE_ROLLBACK");
    return memo;
  }
  function load(env,persist=false){
    // Coalesce cron and demand refreshes within one isolate.
    if(persist){
      if(!pendingScheduled)pendingScheduled=(async()=>{
        if(pending)await pending.catch(()=>{});
        return refresh(env,true);
      })().finally(()=>{pendingScheduled=null;});
      return pendingScheduled;
    }
    if(pendingScheduled)return pendingScheduled;
    if(!pending)pending=refresh(env,false).catch(e=>{lastFailure=e;failures++;retryAt=Date.now()+Math.min(120000,5000*2**Math.min(failures-1,5));throw e;}).finally(()=>{pending=null;});
    return pending;
  }
  return {
    async fetch(req,env){
      const start=performance.now(),path=new URL(req.url).pathname;
      if(!PATHS.has(path))return json({error:"Not found"},404);
      if(req.method==="OPTIONS")return new Response(null,{status:204,headers:H});
      if(req.method!=="GET")return json({error:"Method not allowed"},405,{Allow:"GET, OPTIONS"});
      if(!env.API_KEY)return json({error:"API_KEY is not configured"},503);
      const key=req.headers.get("X-API-Key")||req.headers.get("Authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
      if(!equal(key,env.API_KEY))return json({error:"Unauthorized"},401);
      let saved=await stored(env);
      if(sharkOnly&&!onlyShark(saved))saved=null;
      if(saved&&age(saved.meta)<=MAX_AGE_MS&&fetchedAge(saved.meta)<=POLL_MS)
        return output(req,saved,age(saved.meta)<=CHECK_FRESH_MS?"fresh":"stale",start);
      let failure;
      try{
        if(Date.now()<retryAt)throw lastFailure??new Error("SOURCE_NETWORK_ERROR");
        const fresh=await load(env);
        if(sharkOnly&&!onlyShark(fresh))throw new Error("SOURCE_ROLLBACK");
        if(age(fresh.meta)<=MAX_AGE_MS)return output(req,fresh,age(fresh.meta)<=CHECK_FRESH_MS?"fresh":"stale",start);
        failure=new Error("STALE_EXPIRED");
      }catch(e){failure=e;}
      saved=memo??saved;
      if(sharkOnly&&!onlyShark(saved))saved=null;
      if(saved&&age(saved.meta)<=MAX_AGE_MS)return output(req,saved,"stale",start);
      if(saved&&age(saved.meta)>MAX_AGE_MS)return json({error:"Price source unavailable",code:"STALE_EXPIRED"},503,{"X-Data-Status":"expired","X-Data-Age-Seconds":String(Math.floor(age(saved.meta)/1000)),"X-Backup-Age-Seconds":String(Math.floor(fetchedAge(saved.meta)/1000))});
      const code=String(failure?.message||"SOURCE_NETWORK_ERROR");
      const safe=/^(SOURCE_HTTP_\d{3}|SOURCE_TIMEOUT|SOURCE_TOO_LARGE|SOURCE_TOO_LARGE_OR_MISSING|INVALID_JSON|INVALID_SCHEMA|SOURCE_ROLLBACK|STALE_EXPIRED)$/.test(code)?code:"SOURCE_NETWORK_ERROR";
      return json({error:"Price source unavailable",code:safe},safe==="SOURCE_TIMEOUT"?504:safe==="STALE_EXPIRED"?503:502);
    },
    async scheduled(event,env,ctx){ctx.waitUntil(load(env,true));}
  };
}
export default createWorker();
