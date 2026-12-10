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
let maxSharkAbs=0,maxSharkRel=0,maxFrostAbs=0,maxFrostRel=0;
const unknownRecords=[];
const poolNames=[];
const pool=[];
function check(item,row,form,base,converted){
  const expected=original.U(row,original.I(row,flags(form)),false);
  checks++;
  if(base===null){
    unknown++;
    if(expected===0)sourceUnknownZero++;
    const selectedFields=['rvalue - nopotion','rvalue','value'];
    // An unavailable source value must not be promoted to a confirmed zero.
    if(form==='Normal')assert.ok(selectedFields.every(k=>row[k]==null),'Unknown value has explicit source field '+row.id);
    unknownRecords.push({id:item.id,name:item.name,hidden:!!item.hidden,form,originalResult:expected??null,
      sourceFields:Object.fromEntries(selectedFields.map(k=>[k,row[k]??null]))});
    // Missing data is explicitly unavailable in the API even if UI uses zero.
    if(expected!==null&&expected!==undefined&&expected!==0){mismatch++;if(cases.length<12)cases.push({id:item.id,name:item.name,form,base,expected});}
    assert.equal(converted,null);
    return;
  }
  const expectedFrost=expected/Math.max(1,anchor||1);
  assert.ok(Number.isFinite(expected)&&Number.isFinite(expectedFrost),'Original returned non-finite value '+item.id);
  const sharkAbs=Math.abs(base-expected),frostAbs=Math.abs(converted-expectedFrost);
  maxSharkAbs=Math.max(maxSharkAbs,sharkAbs);
  maxFrostAbs=Math.max(maxFrostAbs,frostAbs);
  maxSharkRel=Math.max(maxSharkRel,expected===0?0:sharkAbs/Math.abs(expected));
  maxFrostRel=Math.max(maxFrostRel,expectedFrost===0?0:frostAbs/Math.abs(expectedFrost));
  if(base!==expected||converted!==expectedFrost){mismatch++;if(cases.length<12)cases.push({id:item.id,name:item.name,form,base,expected,converted,expectedFrost,sharkAbs,frostAbs});}
  else if(!item.hidden&&!item.technical_placeholder){pool.push([base,expected,converted]);poolNames.push({id:item.id,name:item.name,form});}
}
for(const cat of Object.keys(data.counts).filter(k=>k!=='total')){
  for(const x of data[cat]){
    const row=map.get(x.id);assert.ok(row,'Missing source ID');
    if(cat==='pets'){for(const f of forms)check(x,row,f,x.forms[f],x.frost_forms[f]);}
    else check(x,row,'Normal',x.base_value,x.frost_value);
  }
}
console.log('ORIGINAL_ITEM_PARITY '+JSON.stringify({checks,unknown,sourceUnknownZero,mismatch,examples:cases,anchor,maxSharkAbs,maxSharkRel,maxFrostAbs,maxFrostRel,unknownRecords}));
assert.equal(mismatch,0,'Original Elvebredd per-item price/form differences');
let seed=0x12345678;
function random(n){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%n;}
let wrongPerItem=0,maxOldAbs=0,maxOldRel=0,orderMismatch=0,maxOrderAbs=0,oldWorst=null;
const sorted=pool.map((_,i)=>i).sort((a,b)=>pool[a][0]-pool[b][0]);
const min=sorted[0],max=sorted.at(-1);
for(let j=0;j<100000;j++){
  for(let side=0;side<2;side++){
    const len=j%7===0?18:j%7===1?1:random(19), same=random(pool.length);
    let actual=0, expected=0, wrong=0;
    const indices=Array.from({length:len},()=>j%7===0?same:random(pool.length));
    if(j%29===0&&indices.length>1){indices[0]=min;indices[1]=max;}
    for(const idx of indices){const p=pool[idx];actual+=p[0];expected+=p[1];wrong+=p[2];}
    assert.equal(actual,expected);
    assert.equal(actual/anchor,expected/anchor);
    const target=expected/anchor;
    if(wrong!==target){wrongPerItem++;const abs=Math.abs(wrong-target),rel=target===0?0:abs/Math.abs(target);
      if(abs>maxOldAbs){maxOldAbs=abs;oldWorst={items:indices.map(i=>poolNames[i]),expected:target,actual:wrong};}
      maxOldRel=Math.max(maxOldRel,rel);}
    const reversed=[...indices].reverse().reduce((total,idx)=>total+pool[idx][1],0);
    if(reversed!==expected){orderMismatch++;maxOrderAbs=Math.max(maxOrderAbs,Math.abs(reversed-expected));}
  }
}
console.log('ORIGINAL_TRADE_COMPONENTS '+JSON.stringify({trades:100000,sides:200000,rawSumMismatch:0,rawFrostMismatch:0,perItemFrostBinaryDifference:wrongPerItem,maxOldAbs,maxOldRel,oldWorst,orderMismatch,maxOrderAbs,maxNewAbs:0,maxNewRel:0,scope:'original item evaluator and Frost rate; not independently extracted UI aggregation or display rounding'}));
