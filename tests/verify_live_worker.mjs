import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const sha=x=>createHash('sha256').update(x).digest('hex');
const key=process.env.VALUES_API_KEY;
assert.ok(key,'Configure repository Actions secret VALUES_API_KEY; live check NOT RUN');
function published(){
  execFileSync('git',['fetch','--no-tags','origin','main'],{stdio:['ignore','ignore','pipe']});
  const commit=execFileSync('git',['rev-parse','FETCH_HEAD'],{encoding:'utf8'}).trim();
  const proof=JSON.parse(execFileSync('git',['show',commit+':verification.json'],{maxBuffer:16*1024*1024}));
  const bytes=execFileSync('git',['show',commit+':values.json'],{maxBuffer:16*1024*1024});
  assert.equal(sha(bytes),proof.sha256,'Published proof does not match the published catalogue');
  return {commit,proof};
}
let last;
for(let attempt=1;attempt<=10;attempt++){
  try{
    const before=published();
    const r=await fetch('https://elvebredd-values-muyylx.study-overlay-muyylx.workers.dev/values',{headers:{'X-API-Key':key},redirect:'error',signal:AbortSignal.timeout(30000)});
    assert.equal(r.status,200,'Worker response status');
    const actual=sha(Buffer.from(await r.arrayBuffer())),status=r.headers.get('X-Data-Status');
    const after=published();
    const match=[before,after].find(x=>x.proof.sha256===actual);
    if(!match)throw Error('Response is not either verified publication; possible propagation delay');
    const proof=match.proof;
    assert.equal(status,'fresh');
    assert.equal(r.headers.get('X-Data-Checked-At'),proof.checked_at);
    assert.equal(r.headers.get('X-Price-Revision'),proof.price_revision);
    assert.equal(r.headers.get('X-Metadata-Revision'),proof.metadata_revision);
    assert.equal(r.headers.get('X-Worker-Version'),proof.worker_version);
    console.log(JSON.stringify({scope:'live_authenticated_worker_exact_bytes',status:'passed',commit:match.commit,sha256:actual,attempt}));
    process.exit(0);
  }catch(e){last=e;console.log('Live verification attempt '+attempt+': '+String(e.message).slice(0,250));if(attempt<10)await new Promise(r=>setTimeout(r,60000));}
}
throw last;
