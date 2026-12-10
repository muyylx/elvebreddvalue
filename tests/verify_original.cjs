const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const dir = process.argv[2];
assert.ok(dir, 'reference directory required');
const src = fs.readFileSync(path.join(dir,'rules-module.js'),'utf8');
assert.equal(crypto.createHash('sha256').update(src).digest('hex'),'6e6714592221849c5e8af23eada984763d40aadc3e575a9c6f3d5b650b4a2043');
assert.ok(src.startsWith('50776,196063,e=>'));
const original = Object.create(null);
const context = vm.createContext({register:(a,id)=>{
  assert.ok(id===50776 || id===196063);
  assert.ok(Array.isArray(a));
  for(let i=0;i<a.length;i+=3){assert.equal(a[i+1],0);original[a[i]]=a[i+2];}
}});
vm.runInContext('('+src.slice(src.indexOf('e=>'))+')({s:register})',context,{timeout:1000});
assert.equal(typeof original.U,'function');assert.equal(typeof original.I,'function');assert.equal(typeof original.O,'function');
const catalogue=JSON.parse(fs.readFileSync(path.join(dir,'catalogue.json'),'utf8'));
const data=JSON.parse(fs.readFileSync(process.argv[3] || path.join(dir,'candidate.json'),'utf8'));
const map=new Map(catalogue.pets.map(x=>[x.id,x]));
const forms=['Normal','R','F','FR','N','NR','NF','NFR','M','MR','MF','MFR'];
const flags=f=>({ride:f.includes('R')&&f!=='Normal',fly:f.includes('F'),neon:f.startsWith('N')&&f!=='Normal',mega:f.startsWith('M'),default:!(/^[NM]/.test(f)&&f!=='Normal')});
const dragon=map.get(data.currency.frost_reference_id);
const anchor=original.O(dragon);
assert.equal(anchor,data.currency.frost_in_shark,'Original Frost reference');
let checks=0, unknown=0, mismatch=0, cases=[], sourceUnknownZero=0;
const pool=[];
function check(item,row,form,base,converted){
  const expected=original.U(row,original.I(row,flags(form)),false);
  checks++;
  if(base===null){
    unknown++;
    if(expected===0)sourceUnknownZero++;
    // Missing data is explicitly unavailable in the API even if UI uses zero.
    if(expected!==null&&expected!==undefined&&expected!==0){mismatch++;if(cases.length<12)cases.push({id:item.id,name:item.name,form,base,expected});}
    assert.equal(converted,null);
    return;
  }
  const expectedFrost=expected/Math.max(1,anchor||1);
  if(base!==expected||converted!==expectedFrost){mismatch++;if(cases.length<12)cases.push({id:item.id,name:item.name,form,base,expected,converted,expectedFrost});}
  else if(!item.hidden&&!item.technical_placeholder)pool.push([base,expected,converted]);
}
for(const cat of Object.keys(data.counts).filter(k=>k!=='total')){
  for(const x of data[cat]){
    const row=map.get(x.id);assert.ok(row,'Missing source ID');
    if(cat==='pets'){for(const f of forms)check(x,row,f,x.forms[f],x.frost_forms[f]);}
    else check(x,row,'Normal',x.base_value,x.frost_value);
  }
}
console.log('ORIGINAL_ITEM_PARITY '+JSON.stringify({checks,unknown,sourceUnknownZero,mismatch,examples:cases,anchor}));
assert.equal(mismatch,0,'Original Elvebredd per-item price/form differences');
let seed=0x12345678;
function random(n){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%n;}
let wrongPerItem=0;
for(let j=0;j<100000;j++){
  for(let side=0;side<2;side++){
    const len=j%7===0?18:j%7===1?1:random(19), same=random(pool.length);
    let actual=0, expected=0, wrong=0;
    for(let n=0;n<len;n++){const p=pool[j%7===0?same:random(pool.length)];actual+=p[0];expected+=p[1];wrong+=p[2];}
    assert.equal(actual,expected);
    assert.equal(actual/anchor,expected/anchor);
    if(wrong!==expected/anchor)wrongPerItem++;
  }
}
console.log('ORIGINAL_TRADE_COMPONENTS '+JSON.stringify({trades:100000,sides:200000,rawSumMismatch:0,rawFrostMismatch:0,perItemFrostBinaryDifference:wrongPerItem,scope:'original item evaluator and Frost rate; not independently extracted UI aggregation or display rounding'}));
