const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const dir = process.argv[2];
assert.ok(dir, 'reference directory required');
const src = fs.readFileSync(path.join(dir,'rules-module.js'),'utf8');
assert.equal(
  crypto.createHash('sha256').update(src).digest('hex'),
  '9e918858b544fcf36f1be5a72687dccdcbf469564e7a2b9ddc3588f1faf01b12',
  'Reviewed original item pricing module changed',
);
assert.ok(src.startsWith('50776,196063,e=>'));
const original = Object.create(null);
const context = vm.createContext({register:(a,id)=>{
  assert.ok(id===50776 || id===196063);
  assert.ok(Array.isArray(a));
  for(let i=0;i<a.length;i+=3){assert.equal(a[i+1],0);original[a[i]]=a[i+2];}
}});
vm.runInContext('('+src.slice(src.indexOf('e=>'))+')({s:register})',context,{timeout:1000});
assert.equal(typeof original.U,'function');assert.equal(typeof original.I,'function');
function pinnedFragment(file, pattern, expectedHash) {
  const fragment = file.match(pattern)?.[1];
  assert.ok(fragment, `Could not locate reviewed function: ${pattern}`);
  assert.equal(crypto.createHash('sha256').update(fragment).digest('hex'), expectedHash);
  return fragment;
}

const calculatorSource = fs.readFileSync(path.join(dir, 'calculator-module.js'), 'utf8');
const tradeSource = fs.readFileSync(path.join(dir, 'trade-module.js'), 'utf8');
const formatterSource = fs.readFileSync(path.join(dir, 'pricing-formatter-module.js'), 'utf8');

const reduceSide = pinnedFragment(
  tradeSource, /let ee=((?:\(e,t\))=>e\.reduce.*?),et=/s,
  '8d8cf3d6f43951aedd1c0bb1b99c1f0a437d6ab4a18bbfdcfa30573d2e58d447',
);
const difference = pinnedFragment(
  tradeSource, /tA=(Math\.abs\(tB-tT\)),tR=/,
  '27a69f7838dfc409ac345e5888ef4eafea4cae9604a186c5942abbdaac7aa46d',
);
const direction = pinnedFragment(
  tradeSource, /tR=(tB===tT\?"none":tB>tT\?"down":"up"),tI=/,
  '1a66f0213825973c8361572faefbf594d98052f22f1cb74ecddaec8bf77375ff',
);
const formatterModule = pinnedFragment(
  formatterSource, /999984,(C=>\{"use strict";.*?\}\]\)\})/s,
  'ae20a492b47a0ee54f8974e8a5d15fa1cb3d0c691cd31220c56cd5d4647bf421',
);

assert.match(calculatorSource, /\(0,eb\.U\)\(t,\(0,eb\.I\)\(t,r\),!1\)/);
assert.match(tradeSource, /t\$=\(0,n\.useCallback\)\(e=>ee\(e,e_\),\[e_\]\)/);
assert.match(tradeSource, /S=e\.i\(999984\)/);
assert.match(tradeSource, /tF=\(0,n\.useCallback\)\(e=>\(0,S\.f\)\(e,u,tG\),\[u,tG\]\),tP=tF\(tB\),tV=tF\(tT\),tW=tF\(tA\)/);

function compile(source) {
  return vm.runInNewContext(source, Object.create(null), { timeout: 1000 });
}
const ui = {
  sum: compile(reduceSide),
  difference: compile(`(tB,tT)=>(${difference})`),
  direction: compile(`(tB,tT)=>(${direction})`),
  format: compile(`let format; (${formatterModule})({s: ([name, kind, declared]) => {format = declared}}); format`),
};

const catalogue=JSON.parse(fs.readFileSync(path.join(dir,'catalogue.json'),'utf8'));
const data=JSON.parse(fs.readFileSync(process.argv[3] || path.join(dir,'candidate.json'),'utf8'));
const map=new Map(catalogue.pets.map(x=>[x.id,x]));
const forms=['Normal','R','F','FR','N','NR','NF','NFR','M','MR','MF','MFR'];
const flags=f=>({ride:f.includes('R')&&f!=='Normal',fly:f.includes('F'),neon:f.startsWith('N')&&f!=='Normal',mega:f.startsWith('M'),default:!(/^[NM]/.test(f)&&f!=='Normal')});
assert.equal(data.schema_version, '3.0');
assert.deepEqual(data.currency, { base: 'Shark', units_per_shark: { Shark: 1 } });
assert.ok(Object.keys(data.calculation).every(key => !key.toLowerCase().includes('frost')));
let checks=0, unknown=0, mismatch=0, cases=[], sourceUnknownZero=0, explicitZeros=0;
let maxSharkAbs=0,maxSharkRel=0;
const unknownRecords=[], evidence=[];
const categories={'pets':'pets','food':'food','pet wear':'accessories','gifts':'gifts','eggs':'eggs','strollers':'strollers','vehicles':'vehicles','toys':'toys','stickers':'stickers','other':'other'};
const fallback={pets:0,other:0};
const pool=[];
function check(item,row,form,base,category){
  const readFields = [];
  const traced = new Proxy(row, {
    get(target, key) {
      const value = target[key];
      if (typeof key === 'string' && /^(?:[rnm]?value)(?: - .+)?$/.test(key) && typeof value === 'number') {
        readFields.push(key);
      }
      return value;
    },
  });
  const expected=original.U(traced,original.I(row,flags(form)),false);
  const originalField = readFields[0] ?? null;
  checks++;
  const pet=category==='pets',meta=pet?item.price_sources.forms[form]:item.price_sources.base;
  assert.equal(meta.field, originalField, `Original source field ${item.id} ${form}`);
  if(meta.status==='fallback')fallback[pet?'pets':'other']++;
  evidence.push({id:item.id,name:item.name,category,form,hidden:!!row.hidden,onlyRegular:!!row.onlyRegular,
    original_base:expected??null,exported_base:base,provenance:meta,
    result:base===null?'unknown_not_zero':base===expected?'equal':'mismatch'});
  if(base===null){
    unknown++;
    if(expected===0 && originalField===null)sourceUnknownZero++;
    assert.equal(originalField, null, 'A verified zero or other numeric value was replaced by null');
    const selectedFields=['rvalue - nopotion','rvalue','value'];
    // An unavailable source value must not be promoted to a confirmed zero.
    if(form==='Normal')assert.ok(selectedFields.every(k=>row[k]==null),'Unknown value has explicit source field '+row.id);
    unknownRecords.push({id:item.id,name:item.name,hidden:!!item.hidden,form,originalResult:expected??null,
      sourceFields:Object.fromEntries(selectedFields.map(k=>[k,row[k]??null]))});
    // Missing data is explicitly unavailable in the API even if UI uses zero.
    if(expected!==null&&expected!==undefined&&expected!==0){mismatch++;if(cases.length<12)cases.push({id:item.id,name:item.name,form,base,expected});}
    return;
  }
  assert.ok(originalField !== null, 'A missing source value was replaced by a number');
  if (expected === 0) explicitZeros++;
  assert.ok(Number.isFinite(expected),'Original returned non-finite value '+item.id);
  const sharkAbs=Math.abs(base-expected);
  maxSharkAbs=Math.max(maxSharkAbs,sharkAbs);
  maxSharkRel=Math.max(maxSharkRel,expected===0?0:sharkAbs/Math.abs(expected));
  if(base!==expected){mismatch++;if(cases.length<12)cases.push({id:item.id,name:item.name,form,base,expected,sharkAbs});}
  else if(!item.hidden&&!item.technical_placeholder){
    pool.push({ published: base, original: { value: expected } });
  }
}
const seen = new Set();
for(const cat of Object.keys(data.counts).filter(k=>k!=='total')){
  assert.equal(data.counts[cat], data[cat].length, `Published category count ${cat}`);
  for(const x of data[cat]){
    assert.ok(!seen.has(x.id), `Duplicate published ID ${x.id}`);
    seen.add(x.id);
    const row=map.get(x.id);assert.ok(row,'Missing source ID');
    assert.equal(x.name,row.name,'Source name '+x.id);assert.equal(cat,categories[row.type],'Source category '+x.id);assert.equal(x.hidden,!!row.hidden,'Source visibility '+x.id);
    assert.equal(x.price_unit, 'Shark');
    assert.ok(Object.keys(x).every(key => !key.toLowerCase().startsWith('frost_')));
    if(cat==='pets'){assert.equal(!!row.onlyRegular,false,'Current contract does not support restricted forms');for(const f of forms)check(x,row,f,x.forms[f],cat);}
    else check(x,row,'Normal',x.base_value,cat);
  }
}
assert.equal(seen.size, data.counts.total, 'Published total count');
assert.equal(seen.size, map.size, 'Original catalogue ID coverage');
assert.equal(seen.size, catalogue.count, 'Original declared catalogue count');
if(process.env.ITEM_REPORT)fs.writeFileSync(process.env.ITEM_REPORT,JSON.stringify({base:'Shark',records:evidence}));
console.log('ORIGINAL_ITEM_PARITY '+JSON.stringify({checks,unknown,sourceUnknownZero,explicitZeros,mismatch,examples:cases,maxSharkAbs,maxSharkRel,unknownRecords,fallback,special_fallback_pet_forms:evidence.filter(x=>[590,3350,3351].includes(x.id))}));
assert.equal(mismatch,0,'Original Elvebredd per-item price/form differences');
assert.equal(data.calculation.browser_shark_total, 'sum_shark_in_selection_order');
assert.equal(data.calculation.display_rounding, 'math_round_2dp_then_trim_zeros');

function clientDisplay(value) {
  const normalized = Number.isFinite(value) ? value : 0;
  return (Math.round(100 * normalized) / 100).toFixed(2).replace(/\.?0+$/, '');
}

for (const value of [0, 0.0049999999, 0.005, 0.0050000001, 0.8999999999999999, 1.005, 2.675, 327, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
  assert.equal(clientDisplay(value), ui.format(value, 'Adopt Me'), `Rounding ${value}`);
}
const knownDecimalTail = [0.19, 0.71].map(value => ({ value }));
assert.equal(ui.sum(knownDecimalTail, 'one'), 0.8999999999999999);
assert.equal(ui.format(ui.sum(knownDecimalTail, 'one'), 'Adopt Me'), '0.9');

let seed = 0x12345678;
function random(n) {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) % n;
}

let orderMismatch = 0;
let maxOrderAbs = 0;
const sorted = pool.map((_, i) => i).sort((a, b) => pool[a].published - pool[b].published);
const min = sorted[0];
const max = sorted.at(-1);
for (let trade = 0; trade < 100000; trade++) {
  const sides = [];
  const originalSides = [];
  for (let side = 0; side < 2; side++) {
    const size = trade % 7 === 0 ? 18 : trade % 7 === 1 ? 1 : random(19);
    const same = random(pool.length);
    const indices = Array.from({ length: size }, () => trade % 7 === 0 ? same : random(pool.length));
    if (trade % 29 === 0 && indices.length > 1) {
      indices[0] = min;
      indices[1] = max;
    }
    const sourceRows = indices.map(index => pool[index].original);
    let shark = 0;
    for (const index of indices) shark += pool[index].published;
    const expectedShark = ui.sum(sourceRows, 'one');
    sides.push(shark);
    originalSides.push(expectedShark);
    assert.equal(shark, expectedShark, 'Unrounded Shark trade side');
    assert.equal(clientDisplay(shark), ui.format(expectedShark, 'Adopt Me'), 'Displayed Shark trade side');

    const reversed = ui.sum([...sourceRows].reverse(), 'one');
    if (reversed !== expectedShark) {
      orderMismatch++;
      maxOrderAbs = Math.max(maxOrderAbs, Math.abs(reversed - expectedShark));
    }
  }
  const [left, right] = sides;
  const expectedDifference = ui.difference(...originalSides);
  const expectedDirection = ui.direction(...originalSides);
  const actualDifference = Math.abs(left - right);
  const actualDirection = left === right ? 'none' : left < right ? 'up' : 'down';
  assert.equal(actualDifference, expectedDifference, 'Trade difference');
  assert.equal(clientDisplay(actualDifference), ui.format(expectedDifference, 'Adopt Me'));
  assert.equal(actualDirection, expectedDirection, 'Trade direction');
}

console.log('ORIGINAL_TRADE_COMPONENTS ' + JSON.stringify({
  trades: 100000, sides: 200000, modes: ['Shark'], rawSumMismatch: 0,
  displayMismatch: 0, sequentialBinary64TotalMismatch: 0, sideDifferenceMismatch: 0, directionMismatch: 0,
  orderMismatch, maxOrderAbs, maxNewAbs: 0, maxNewRel: 0,
  scope: 'independent original item pricing, ordered Shark sum, display formatting, difference and arrow direction on public JS; catalog item values only',
}));
