const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const D=require('../src/demand-import.js');
const T=require('../src/control-tower.js');
const {planner}=require('./helpers/planner.cjs');
const {towerUI}=require('./helpers/control-tower.cjs');
const root=path.join(__dirname,'..');
const pivot=(rows,months=['2026-12','2027-01'])=>[['Country Name','Item Code','Description',...months],...rows];
const master=()=>T.master([['Item Code2','Type'],['100_NLC','Soda makers'],['100_NLC','SODA MAKERS'],['200_NLC','Bottles'],['300_NLC','Rental'],['400_NLC','E-com'],['500_NLC','Accessory']]).items;
const report=()=>D.parse(pivot([['NL',100,'A',10,20],['DE','100','A',5,null],['NL',200,'B',0,7]]));
const result=()=>D.aggregate(report(),master());

test('SKU demand discovers changing month columns and normalizes item codes without multiplying master duplicates',()=>{
  const r=result();assert.deepEqual(Object.keys(r.totals),['2026-12','2027-01']);assert.equal(r.totals['2026-12'].soda,15);assert.equal(r.totals['2027-01'].soda,20);assert.equal(r.totals['2027-01'].bottle,7);assert.equal(r.included,42);assert.equal(r.skuCount,2);assert.deepEqual(r.errors,[]);
  const changed=D.parse(pivot([['NL','100_NLC','A',2,3]],['2028-11','2029-02']));assert.deepEqual(changed.months,['2028-11','2029-02']);
});
test('all five source Masterdata Types map to planner groups rather than product descriptions',()=>{
  for(const [i,g] of D.GROUPS.entries()){const r=D.aggregate(D.parse(pivot([['NL',(i+1)*100,'Misleading Rental description',6]],['2026-11'])),master());assert.equal(r.totals['2026-11'][g],6);}
});
test('a workbook selects one candidate rather than adding pivot copies and detail together',()=>{
  const detail=[['Item Code','Scheduled Ship Date Bucket','Open Quantity'],[100,'2026-12',15]];
  const b=D.discover([{name:'Detail',matrix:detail},{name:'Pivot',matrix:pivot([['NL',100,'A',15]],['2026-12'])},{name:'Copy',matrix:pivot([['NL',100,'A',15]],['2026-12'])}]);
  assert.equal(b.candidates.length,3);assert.equal(b.candidates[0].name,'Pivot');assert.equal(D.aggregate(b.candidates[0].report,master()).included,15);
});
test('pivot titles, leading blank rows and grand totals do not become demand rows',()=>{
  const r=D.parse([[],[],['Sum of Open Quantity'],...pivot([['NL',100,'A',10,0],['Grand Total',null,null,10,0]])]);
  assert.equal(r.sourceRows,1);assert.equal(r.ignored,1);assert.equal(r.rows[0].row,5);assert.equal(D.aggregate(r,master()).included,10);
});
test('pivot blank cells are explicit zeros and duplicate country/item rows block rather than double-count',()=>{
  const r=D.parse(pivot([['NL',100,'A',null,0],['NL',100,'A',2,3]]));assert.match(r.errors.join(' '),/repeated Country/);assert.equal(r.rows[0].qty,0);assert.equal(r.blankCells,1);
});
test('malformed, negative, fractional, missing detailed quantities and duplicate month headers block',()=>{
  for(const value of ['bad',-1,1.2,'1,2'])assert.ok(D.parse(pivot([['NL',100,'A',value,0]])).errors.length);
  assert.match(D.parse(pivot([['NL',100,'A',2,3]],['2026-12','2026-12'])).errors.join(' '),/Duplicate/);
  assert.match(D.parse(pivot([['NL',100,'A',2,3]],['2026-12','2027-13'])).errors.join(' '),/Invalid month/);
  const r=D.parse([['Item Code','Scheduled Ship Date Bucket','Open Quantity'],[100,'2026-12',null]]);assert.ok(r.errors.length);
});
test('invalid detailed months and missing item codes are not silently skipped',()=>{
  assert.ok(D.parse([['Item Code','Scheduled Ship Date Bucket','Open Quantity'],[100,'2026-13',2]]).errors.length);
  assert.match(D.parse(pivot([['NL',null,'SKU missing',3,2]])).errors.join(' '),/Item Code is missing/);
});
test('detailed order rows sum Open Quantity by scheduled month and preserve valid repeated item rows',()=>{
  const r=D.aggregate(D.parse([['Item Code','Scheduled Ship Date Bucket','Open Quantity','Quantity Ordered'],[100,'2026-12',10,999],[100,'2026-12',5,999],[100,'2027-01',0,999]]),master());
  assert.equal(r.included,15);assert.equal(r.totals['2027-01'].soda,0);assert.equal(r.totals['2026-12'].soda,15);
});
test('missing/conflicting SKU classifications remain quantified and cannot become arbitrary categories',()=>{
  const m=master();m['200_NLC'].group='Conflicting masterdata';
  const r=D.aggregate(D.parse(pivot([['NL',100,'A',5,0],['NL',200,'B',3,0],['NL',999,'X',2,0]])),m);
  assert.equal(r.included,5);assert.equal(r.excluded,5);assert.equal(r.issues.length,2);assert.equal(r.months['2026-12'].total,10);assert.match(r.issues.map(i=>i.reason).join(' '),/Not found.*|conflicting/);
});
test('unrecognized source categories need an explicit mapping or exclusion, and mappings are case-insensitive',()=>{
  const m={'A_NLC':{group:'Promo Pack'}};const p=D.parse(pivot([['NL','A_NLC','A',4,0]]));
  assert.match(D.aggregate(p,m).errors.join(' '),/Choose a planner group/);
  assert.equal(D.aggregate(p,m,{'promo pack':'ecom'}).totals['2026-12'].ecom,4);
  const excluded=D.aggregate(p,m,{'promo pack':''});assert.deepEqual(excluded.errors,[]);assert.equal(excluded.excluded,4);assert.equal(excluded.issues[0].reason,'Category explicitly excluded');
  assert.match(D.aggregate(p,m,{'promo pack':'fake'}).errors.join(' '),/Invalid/);
});
test('empty Masterdata cannot apply even if exclusions would otherwise be approved',()=>{
  const r=D.aggregate(report(),{});assert.match(r.errors.join(' '),/Import Masterdata/);assert.throws(()=>D.replacement({},r));
});
test('monthly replacement clears stale absent groups and keeps months outside the source horizon',()=>{
  const s={pgDemand:{'2026-11':{soda:999,bottle:888},'2027-2':{rental:123}},demModeOvr:{'2027-2':'mps'},mps:[{job:'J'}]},before=structuredClone(s);
  const r=D.replacement(s,result(),{info:{source:'test'}});assert.equal(r.pgDemand['2026-11'].soda,15);assert.equal(r.pgDemand['2026-11'].bottle,0);assert.equal(r.pgDemand['2026-11'].rental,0);assert.equal(r.pgDemand['2027-2'].rental,123);assert.equal(r.demModeOvr['2026-11'],'pg');assert.equal(r.demModeOvr['2027-2'],'mps');assert.deepEqual(s,before);assert.deepEqual(r.mps,s.mps);
  assert.deepEqual(D.replacement(s,result(),{useSource:false}).demModeOvr,s.demModeOvr);
  assert.deepEqual(D.replacement(r,result()).pgDemand,r.pgDemand);
});
test('demand bridge requires exclusion/replacement approvals and commits one Undo checkpoint',()=>{
  const p=planner();p.run('render=function(){save();};');p.set('pgDemand',{'2026-11':{soda:99}});
  const r=D.aggregate(D.parse(pivot([['NL',100,'A',5,0],['NL',999,'X',2,0]])),master());
  const b=p.context.window.LineSightDemandBridge,t=b.preview(r,{info:{source:'test'}}),before=p.json('fullState()');
  assert.throws(()=>b.commit(t),/excluded/);assert.throws(()=>b.commit(t,{approveExcluded:true}),/replacement/);assert.deepEqual(p.json('fullState()'),before);
  b.commit(t,{approveExcluded:true,approveReplace:true});assert.equal(p.run("getPGD('2026-11','soda')"),5);assert.equal(p.run('undoStack.length'),1);assert.deepEqual(p.json('undoStack[0]'),before);assert.equal(JSON.parse(p.storage.get('ls_planner')).demandImportInfo.source,'test');
});
test('demand bridge rejects in-memory and other-tab edits after preview',()=>{
  for(const otherTab of [false,true]){const p=planner(),b=p.context.window.LineSightDemandBridge,t=b.preview(result(),{});
    if(otherTab)p.storage.set('ls_planner','other tab');else p.set('pgDemand',{'2026-11':{soda:444}});
    const before=p.json('fullState()');assert.throws(()=>b.commit(t),/plan changed/);assert.deepEqual(p.json('fullState()'),before);}
});
test('demand quota failure leaves memory and history unchanged',()=>{
  const p=planner(),b=p.context.window.LineSightDemandBridge,t=b.preview(result(),{}),before=p.json('fullState()');
  p.context.localStorage.setItem=()=>{throw Error('Quota exceeded');};assert.throws(()=>b.commit(t),/Quota/);assert.deepEqual(p.json('fullState()'),before);assert.equal(p.run('undoStack.length'),0);
});
test('demand provenance follows snapshots, saved versions/cloud state, load and reset',()=>{
  const p=planner();p.set('demandImportInfo',{source:'private.xlsx',months:['2026-12']});p.run('var demandSaved=snapshotState();demandImportInfo=null;applyState(demandSaved);');assert.equal(p.json('fullState()').demandImportInfo.source,'private.xlsx');p.run('save();demandImportInfo=null;load();');assert.equal(p.run('demandImportInfo.source'),'private.xlsx');p.run('render=function(){};resetData();');assert.equal(p.run('demandImportInfo'),null);
});

async function ui({items=master(),existing={},refStatus='ready'}={}){
  const p=planner();p.run('render=function(){save();};');p.set('pgDemand',existing);
  let ref={status:refStatus,master:items,source:{source:'synthetic-master.xlsx'}};
  p.context.window.LineSightDemandImport=D;p.context.window.LineSightTowerUI={getDemandReference:async()=>structuredClone(ref)};
  p.context.Worker=class{terminate(){this.stopped=true;}postMessage({file}){queueMicrotask(()=>{if(!this.stopped)this.onmessage({data:file.error?{error:file.error}:{result:D.discover(file.sheets||[{name:'Monthly',matrix:file.matrix}])}});});}};
  vm.runInContext(fs.readFileSync(path.join(root,'src/demand-import-ui.js'),'utf8'),p.context);
  const element=id=>{p.run('document.getElementById('+JSON.stringify(id)+')');return p.elements.get(id);};
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  return {p,element,flush,setRef:r=>{ref=r;},html:()=>element('imp-preview').innerHTML,async upload(matrix,name='synthetic-demand.xlsx'){element('imp-file').files=[{matrix,name}];element('imp-file').onchange();await flush();}};
}
test('one Excel demand input previews without writing, then applies real product-group demand values',async()=>{
  const u=await ui(),before=u.p.json('fullState()');await u.upload(pivot([['NL',100,'A',10,20]]));assert.deepEqual(u.p.json('fullState()'),before);assert.match(u.html(),/Review SKU demand/);await u.element('demand-apply').onclick();assert.equal(u.p.run("pgDem('2026-11','soda')"),10);assert.equal(u.p.run("demandModeFor('2027-0')"),'pg');assert.match(u.element('demand-import-message').textContent,/snapshot saved/);
});
test('demand UI cannot bypass exclusions and replacement checkboxes',async()=>{
  const u=await ui({existing:{'2026-11':{soda:999}}}),before=u.p.json('fullState()');await u.upload(pivot([['NL',100,'A',10,0],['NL',999,'X',5,0]]));
  await u.element('demand-apply').onclick();assert.deepEqual(u.p.json('fullState()'),before);
  u.element('demand-approve-excluded').checked=true;u.element('demand-approve-replace').checked=true;await u.element('demand-apply').onclick();assert.equal(u.p.run("getPGD('2026-11','soda')"),10);assert.equal(u.p.run('demandImportInfo.excluded'),5);
});
test('master changes between preview and Apply force a fresh review with changed mapping',async()=>{
  const u=await ui();await u.upload(pivot([['NL',100,'A',10,0]]));const m=master();m['100_NLC'].group='Rental';u.setRef({status:'ready',master:m,source:{source:'new-master'}});await u.element('demand-apply').onclick();assert.equal(u.p.run('Object.keys(pgDemand).length'),0);assert.match(u.element('demand-import-message').textContent,/Masterdata changed/);await u.element('demand-apply').onclick();assert.equal(u.p.run("getPGD('2026-11','rental')"),10);
});
test('missing masterdata blocks Apply and a later Masterdata import can be reviewed without reupload',async()=>{
  const u=await ui({items:{}});await u.upload(pivot([['NL',100,'A',10,0]]));await u.element('demand-apply').onclick();assert.equal(u.p.run('Object.keys(pgDemand).length'),0);assert.match(u.html(),/Import Masterdata/);u.setRef({status:'ready',master:master(),source:{source:'now imported'}});await u.element('demand-review').onclick();await u.element('demand-apply').onclick();assert.equal(u.p.run("getPGD('2026-11','soda')"),10);
});
test('cancelled/superseded demand callbacks cannot apply a stale report',async()=>{
  const u=await ui();await u.upload(pivot([['NL',100,'A',10,0]]));const old=u.element('demand-apply').onclick;u.element('demand-cancel').onclick();await old();assert.equal(u.p.run('Object.keys(pgDemand).length'),0);await u.upload(pivot([['NL',100,'A',20,0]]));await old();assert.equal(u.p.run('Object.keys(pgDemand).length'),0);await u.element('demand-apply').onclick();assert.equal(u.p.run("getPGD('2026-11','soda')"),20);
});
test('changing a category invalidates the previous ticket before async preview finishes',async()=>{
  const u=await ui();await u.upload(pivot([['NL',100,'A',10,0]]));const old=u.element('demand-apply').onclick;u.element('demand-map-0').onchange({target:{value:'rental'}});await old();assert.equal(u.p.run('Object.keys(pgDemand).length'),0);await u.flush();await u.element('demand-apply').onclick();assert.equal(u.p.run("getPGD('2026-11','rental')"),10);
});
test('uploaded filenames, descriptions and category values are HTML escaped in the new demand preview',async()=>{
  const payload='<img src=x onerror=alert(1)>',u=await ui({items:{'A_NLC':{group:payload}}});await u.upload(pivot([['NL','A_NLC',payload,1,0]]),payload+'.xlsx');assert.doesNotMatch(u.html(),/<img/);assert.match(u.html(),/&lt;img/);
});
test('storage errors are visible and do not create false demand import success',async()=>{
  const u=await ui();await u.upload(pivot([['NL',100,'A',10,0]]));u.p.context.localStorage.setItem=()=>{throw Error('Quota exceeded');};await u.element('demand-apply').onclick();assert.equal(u.p.run('Object.keys(pgDemand).length'),0);assert.match(u.element('demand-import-message').textContent,/not saved.*Quota/);
});
test('demand Masterdata reference is read-only and a fresh read detects another-tab updates',async()=>{
  const state={version:1,revision:1,master:{items:master(),issues:[]},stock:[],transactions:[],imports:{master:{source:'test'}},watch:[]};const u=await towerUI(state),before=structuredClone(u.saved());
  const r=await u.api.getDemandReference({fresh:true});assert.equal(r.status,'ready');assert.equal(r.master['100_NLC'].group,'Soda makers');assert.deepEqual(u.saved(),before);u.saved().master.items['100_NLC'].group='Rental';assert.equal((await u.api.getDemandReference({fresh:true})).master['100_NLC'].group,'Rental');
});
test('demand Excel worker parses quoted CSV offline using the same monthly adapter',async()=>{
  const messages=[],scope={console,Date,Math,Map,Set,JSON,ArrayBuffer,Uint8Array,TextDecoder,TextEncoder,postMessage:m=>messages.push(m)};scope.self=scope;const ctx=vm.createContext(scope);ctx.importScripts=(...files)=>files.forEach(f=>vm.runInContext(fs.readFileSync(path.resolve(root,'src',f.split('?')[0]),'utf8'),ctx));vm.runInContext(fs.readFileSync(path.join(root,'src/demand-import-worker.js'),'utf8'),ctx);
  const bytes=new TextEncoder().encode('Country Name,Item Code,Description,2026-12,2027-01\nNL,100,"A, quoted",10,20\n');await ctx.self.onmessage({data:{file:{size:bytes.length,arrayBuffer:async()=>bytes.buffer}}});const r=messages.find(m=>m.result)?.result;assert.ok(r,JSON.stringify(messages));assert.equal(r.candidates[0].report.rows[0].description,'A, quoted');assert.equal(r.candidates[0].report.rows[1].qty,20);
});
