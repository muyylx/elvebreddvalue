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
assert.equal(typeof original.U,'function');assert.equal(typeof original.I,'function');assert.equal(typeof original.O,'function');
function pinnedFragment(file, pattern, expectedHash) {
  const fragment = file.match(pattern)?.[1];
  assert.ok(fragment, `Could not locate reviewed function: ${pattern}`);
  assert.equal(crypto.createHash('sha256').update(fragment).digest('hex'), expectedHash);
  return fragment;
}

const calculatorSource = fs.readFileSync(path.join(dir, 'calculator-module.js'), 'utf8');
const tradeSource = fs.readFileSync(path.join(dir, 'trade-module.js'), 'utf8');
const formatterSource = fs.readFileSync(path.join(dir, 'pricing-formatter-module.js'), 'utf8');

const findFrostDragon = pinnedFragment(
  calculatorSource, /=(?:\(0,[A-Za-z_$]+\.useMemo\))\((\(\)=>"Adopt Me"===tj&&tN\.find\(e=>"Frost Dragon"===e\.name\)\|\|null),\[tj,tN\]\)/,
  '9ca55d0b17a86f9b6b8e5fbed9e5a7914a145b5ad20132b339b8dd4a384db2cc',
);
const convertFrost = pinnedFragment(
  calculatorSource, /,d=("Adopt Me"===h\?c\/Math\.max\(1,s\|\|1\):c);return\{primaryValue:c,secondaryValue:d/,
  '56d81ce307df8f2c419217e7b7ccab3a4229ca658dfec0ccec5b2ace5e49773d',
);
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
  formatterSource, /999984,(e=>\{.*?\}\]\)\})/s,
  '3e76473387e6235724c6c014c17816e6a36b2d9a90ea923f1010753d4dcbd25b',
);

assert.match(calculatorSource, /\(0,eb\.U\)\(t,\(0,eb\.I\)\(t,r\),!1\)/);
assert.match(calculatorSource, /s=\(0,eb\.O\)\(rs\)\|\|1,/);
assert.match(tradeSource, /t\$=\(0,n\.useCallback\)\(e=>ee\(e,e_\),\[e_\]\)/);
assert.match(tradeSource, /S=e\.i\(999984\)/);
assert.match(tradeSource, /tF=\(0,n\.useCallback\)\(e=>\(0,S\.f\)\(e,u,tG\),\[u,tG\]\),tP=tF\(tB\),tV=tF\(tT\),tW=tF\(tA\)/);

function compile(source) {
  return vm.runInNewContext(source, Object.create(null), { timeout: 1000 });
}
const ui = {
  frostDragon: compile(`(tj,tN)=>(${findFrostDragon})()`),
  toFrost: compile(`(c,s,h)=>(${convertFrost})`),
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
const dragon = ui.frostDragon('Adopt Me', catalogue.pets);
assert.ok(dragon, 'Could not locate Frost reference in original calculator');
assert.equal(dragon.id, data.currency.frost_reference_id, 'Original Frost reference ID');
const anchor = original.O(dragon);
assert.equal(anchor, data.currency.frost_in_shark, 'Original Frost reference price');
assert.equal(data.currency.units_per_shark.Shark, 1);
assert.equal(data.currency.units_per_shark.Frost, ui.toFrost(1, anchor, 'Adopt Me'));
let checks=0, unknown=0, mismatch=0, cases=[], sourceUnknownZero=0, explicitZeros=0;
let maxSharkAbs=0,maxSharkRel=0,maxFrostAbs=0,maxFrostRel=0;
const unknownRecords=[], evidence=[];
const categories={'pets':'pets','food':'food','pet wear':'accessories','gifts':'gifts','eggs':'eggs','strollers':'strollers','vehicles':'vehicles','toys':'toys','stickers':'stickers','other':'other'};
const decimalDiff={pets:0,other:0,maxAbs:0};
const fallback={pets:0,other:0};
const poolNames=[];
const pool=[];
function check(item,row,form,base,converted,category){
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
  const decimal=pet?item.frost_forms_decimal[form]:item.frost_value_decimal;
  assert.equal(meta.field, originalField, `Original source field ${item.id} ${form}`);
  const originalConverted=originalField===null?null:ui.toFrost(expected, anchor, 'Adopt Me');
  if(meta.status==='fallback')fallback[pet?'pets':'other']++;
  if(base!==null){
    assert.ok(typeof decimal==='string'&&Number.isFinite(Number(decimal)),'Invalid decimal Frost '+item.id+' '+form);
    const delta=Math.abs(Number(decimal)-converted);
    if(delta){decimalDiff[pet?'pets':'other']++;decimalDiff.maxAbs=Math.max(decimalDiff.maxAbs,delta);}
  }else assert.equal(decimal,null);
  evidence.push({id:item.id,name:item.name,category,form,hidden:!!row.hidden,onlyRegular:!!row.onlyRegular,
    original_base:expected??null,exported_base:base,original_converted:originalConverted,exported_converted:converted,
    decimal_frost:decimal,provenance:meta,result:base===null?'unknown_not_zero':base===expected&&converted===originalConverted?'equal':'mismatch'});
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
    assert.equal(converted,null);
    return;
  }
  assert.ok(originalField !== null, 'A missing source value was replaced by a number');
  if (expected === 0) explicitZeros++;
  const expectedFrost=originalConverted;
  assert.ok(Number.isFinite(expected)&&Number.isFinite(expectedFrost),'Original returned non-finite value '+item.id);
  const sharkAbs=Math.abs(base-expected),frostAbs=Math.abs(converted-expectedFrost);
  maxSharkAbs=Math.max(maxSharkAbs,sharkAbs);
  maxFrostAbs=Math.max(maxFrostAbs,frostAbs);
  maxSharkRel=Math.max(maxSharkRel,expected===0?0:sharkAbs/Math.abs(expected));
  maxFrostRel=Math.max(maxFrostRel,expectedFrost===0?0:frostAbs/Math.abs(expectedFrost));
  if(base!==expected||converted!==expectedFrost){mismatch++;if(cases.length<12)cases.push({id:item.id,name:item.name,form,base,expected,converted,expectedFrost,sharkAbs,frostAbs});}
  else if(!item.hidden&&!item.technical_placeholder){
    pool.push({
      published: { value: base, secondaryValue: converted },
      original: { value: expected, secondaryValue: expectedFrost },
    });
    poolNames.push({id:item.id,name:item.name,form});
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
    if(cat==='pets'){assert.equal(!!row.onlyRegular,false,'Current contract does not support restricted forms');for(const f of forms)check(x,row,f,x.forms[f],x.frost_forms[f],cat);}
    else check(x,row,'Normal',x.base_value,x.frost_value,cat);
  }
}
assert.equal(seen.size, data.counts.total, 'Published total count');
assert.equal(seen.size, map.size, 'Original catalogue ID coverage');
assert.equal(seen.size, catalogue.count, 'Original declared catalogue count');
if(process.env.ITEM_REPORT)fs.writeFileSync(process.env.ITEM_REPORT,JSON.stringify({base:'Shark',converted:'Frost',records:evidence}));
console.log('ORIGINAL_ITEM_PARITY '+JSON.stringify({checks,unknown,sourceUnknownZero,explicitZeros,mismatch,examples:cases,anchor,maxSharkAbs,maxSharkRel,maxFrostAbs,maxFrostRel,unknownRecords,fallback,decimal_frost_number_differences:decimalDiff,special_fallback_pet_forms:evidence.filter(x=>[590,3350,3351].includes(x.id))}));
assert.equal(mismatch,0,'Original Elvebredd per-item price/form differences');
assert.equal(data.calculation.browser_frost_total, 'sum_per_item_frost_in_selection_order');
assert.equal(data.calculation.browser_shark_total, 'sum_shark_in_selection_order');
assert.equal(data.calculation.display_rounding, 'math_round_2dp_then_trim_zeros');

function clientDisplay(value) {
  return (Math.round(100 * value) / 100).toFixed(2).replace(/\.?0+$/, '');
}

for (const value of [0, 0.0049999999, 0.005, 0.0050000001, 0.8999999999999999, 1.005, 2.675, 327]) {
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

let sumThenDivideDifferences = 0;
let sumThenDivideDisplayDifferences = 0;
let maxOldAbs = 0;
let maxOldRel = 0;
let orderMismatch = 0;
let maxOrderAbs = 0;
let oldWorst = null;
const sorted = pool.map((_, i) => i).sort((a, b) => pool[a].published.value - pool[b].published.value);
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
    let frost = 0;
    for (const index of indices) {
      shark += pool[index].published.value;
      frost += pool[index].published.secondaryValue;
    }
    const expectedShark = ui.sum(sourceRows, 'one');
    const expectedFrost = ui.sum(sourceRows, 'two');
    sides.push([shark, frost]);
    originalSides.push([expectedShark, expectedFrost]);
    assert.equal(shark, expectedShark, 'Unrounded Shark trade side');
    assert.equal(frost, expectedFrost, 'Unrounded Frost trade side');
    assert.equal(clientDisplay(shark), ui.format(expectedShark, 'Adopt Me'), 'Displayed Shark trade side');
    assert.equal(clientDisplay(frost), ui.format(expectedFrost, 'Adopt Me'), 'Displayed Frost trade side');

    const alternate = shark / anchor;
    if (alternate !== expectedFrost) {
      sumThenDivideDifferences++;
      if (clientDisplay(alternate) !== ui.format(expectedFrost, 'Adopt Me')) sumThenDivideDisplayDifferences++;
      const abs = Math.abs(alternate - expectedFrost);
      const rel = expectedFrost === 0 ? 0 : abs / Math.abs(expectedFrost);
      if (abs > maxOldAbs) {
        maxOldAbs = abs;
        oldWorst = {items: indices.map(i => poolNames[i]), expected: expectedFrost, actual: alternate};
      }
      maxOldRel = Math.max(maxOldRel, rel);
    }

    const reversed = ui.sum([...sourceRows].reverse(), 'one');
    if (reversed !== expectedShark) {
      orderMismatch++;
      maxOrderAbs = Math.max(maxOrderAbs, Math.abs(reversed - expectedShark));
    }
  }
  for (const mode of [0, 1]) {
    const left = sides[0][mode];
    const right = sides[1][mode];
    const expectedDifference = ui.difference(originalSides[0][mode], originalSides[1][mode]);
    const expectedDirection = ui.direction(originalSides[0][mode], originalSides[1][mode]);
    const actualDifference = Math.abs(left - right);
    const actualDirection = left === right ? 'none' : left < right ? 'up' : 'down';
    assert.equal(actualDifference, expectedDifference, 'Trade difference');
    assert.equal(clientDisplay(actualDifference), ui.format(expectedDifference, 'Adopt Me'));
    assert.equal(actualDirection, expectedDirection, 'Trade direction');
  }
}

console.log('ORIGINAL_TRADE_COMPONENTS ' + JSON.stringify({
  trades: 100000, sides: 200000, modes: ['Shark', 'Frost'], rawSumMismatch: 0, rawFrostMismatch: 0,
  displayMismatch: 0, sequentialBinary64TotalMismatch: 0, sideDifferenceMismatch: 0, directionMismatch: 0,
  sumThenDivideDifferences, sumThenDivideDisplayDifferences, maxOldAbs, maxOldRel, oldWorst,
  orderMismatch, maxOrderAbs, maxNewAbs: 0, maxNewRel: 0,
  scope: 'independent original item, Frost conversion, ordered Shark/Frost sum, display formatting, difference and arrow direction on public JS; catalog item values only',
}));
