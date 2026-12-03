const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const W=require('../src/work-orders.js');
const P=require('../src/production.js');
const {planner}=require('./helpers/planner.cjs');
const headers=['Work Order','Assembly','WO Status','UOM','Start','Complet.','Remain.','Planned Start Date','Machine line','Manufacturing Dep'];
const matrix=(job='QA-DUP')=>[headers,[job,'QA_NLC','Planned','ea',100,20,80,'04-12-2026','CFC-L2','CFC']];
const options={asOf:'2026-12-03',source:'synthetic.csv',at:'2026-12-03T10:00:00Z'};
const duplicates=()=>[
  {job:'QA-DUP',sku:'QA_NLC',date:'2026-11-02',line:'Line1',qty:50,produced:10,actualDate:'2026-11-02',dueDate:'2026-11-04',productionBaseline:{qty:10,date:'2026-11-02'}},
  {job:'QA-DUP',sku:'QA_NLC',date:'2026-12-03',line:'Line2',qty:70,manualProduction:{qty:25,date:'2026-12-03'},completionByDate:{a:{date:'2026-12-02',qty:20}},seq:2,runMin:200,setup:10}
];
function resolve(rows,keep=1,report=W.parse(matrix())){
  const first=W.upsert(rows,report,options),g=first.conflicts[0];
  return {report,choices:[{job:g.job,keep,signature:g.signature}],first};
}
function app(rows=duplicates()){
  const p=planner();p.set('mps',rows);p.set('curDate',new Date(2026,11,1));
  p.set('skus',[{code:'QA_NLC',pg:'soda'}]);p.run('reconcileProduction();render=()=>{reconcileProduction();save();};schedulePush=()=>{};lastPlanState=JSON.stringify(fullState());');
  return p;
}
function ticket(p,choices){
  p.context.testReport=W.parse(matrix());p.context.testOptions={...options,resolutions:choices||[]};
  p.run('var conflictTicket=window.LineSightWorkOrderBridge.preview(testReport,testOptions,{});');
  return p.json('conflictTicket');
}
function ui(p){
  p.context.window.LineSightWorkOrders=p.context.LineSightWorkOrders;p.context.window.LineSightProduction=p.context.LineSightProduction;
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/work-orders-ui.js'),'utf8'),p.context);
  return p.context.window.LineSightWorkOrderUI;
}

test('duplicate preview covers every month, selects nothing and does not change original rows',()=>{
  const rows=duplicates(),before=JSON.stringify(rows),result=W.upsert(rows,W.parse(matrix()),options);
  assert.equal(result.conflicts.length,1);assert.equal(result.conflicts[0].rows.length,2);
  assert.equal(result.conflicts[0].keep,null);assert.ok(result.errors.length);assert.equal(JSON.stringify(rows),before);assert.deepEqual(result.batches,rows);
});
test('explicit retained-row selection archives full before-images without summing quantities or actuals',()=>{
  const rows=duplicates(),{report,choices}=resolve(rows),out=W.upsert(rows,report,{...options,resolutions:choices});
  assert.deepEqual(out.errors,[]);assert.equal(out.batches.length,1);const kept=out.batches[0];
  assert.equal(kept.qty,100);assert.equal(kept.date,'2026-12-04');assert.equal(kept.line,'Line2');
  for(const key of ['manualProduction','completionByDate','seq','runMin','setup'])assert.deepEqual(kept[key],rows[1][key]);
  assert.deepEqual(kept.erpDuplicateArchive[0].rows.map(r=>r.batch),rows);assert.equal(out.resolved[0].archived,1);
  assert.equal(P.summarize(kept,{}).produced,25);assert.equal(rows.length,2);assert.equal(rows[1].erpDuplicateArchive,undefined);
});
test('choosing the other original row retains its due date and actual baseline',()=>{
  const rows=duplicates(),{report,choices}=resolve(rows,0),out=W.upsert(rows,report,{...options,resolutions:choices});
  assert.equal(out.batches[0].dueDate,rows[0].dueDate);assert.deepEqual(out.batches[0].productionBaseline,rows[0].productionBaseline);
  assert.equal(out.batches[0].manualProduction,undefined);assert.equal(out.batches[0].produced,10);
});
test('stale, invalid or unsigned retained-row choices cannot resolve a duplicate',()=>{
  const rows=duplicates(),{report,choices}=resolve(rows);
  for(const choice of [{...choices[0],keep:99},{...choices[0],keep:'1'},{job:'QA-DUP',keep:1}])assert.ok(W.upsert(rows,report,{...options,resolutions:[choice]}).errors.length);
  rows[0].qty++;const stale=W.upsert(rows,report,{...options,resolutions:choices});assert.match(stale.errors.join(' '),/changed/);assert.deepEqual(stale.batches,rows);
});
test('different-SKU duplicates and invalid incoming exports remain blocked even with a selection',()=>{
  const rows=duplicates();rows[0].sku='OTHER_NLC';const {report,choices}=resolve(rows);
  assert.match(W.upsert(rows,report,{...options,resolutions:choices}).errors.join(' '),/different SKUs/);
  const clean=duplicates(),c=resolve(clean);const invalid=W.parse([...matrix(),matrix()[1]]);
  const out=W.upsert(clean,invalid,{...options,resolutions:c.choices});assert.ok(out.errors.length);assert.deepEqual(out.batches,clean);assert.deepEqual(out.resolved,[]);
});
test('one unresolved group prevents any partial save or archival of other Jobs',()=>{
  const rows=[...duplicates(),...duplicates().map(r=>({...r,job:'QA-OTHER'}))];const report=W.parse([...matrix(),matrix('QA-OTHER')[1]]);
  const {choices}=resolve(rows,1,report),result=W.upsert(rows,report,{...options,resolutions:choices});
  assert.ok(result.errors.length);assert.deepEqual(result.batches,rows);assert.deepEqual(result.resolved,[]);
});
test('several resolved groups retain correct selected indices while new and unrelated rows survive',()=>{
  const rows=[...duplicates(),...duplicates().map(r=>({...r,job:'QA-OTHER'})),{job:'UNRELATED',sku:'QA_NLC',date:'2026-11-03',line:'Line3',qty:1}];
  const report=W.parse([...matrix(),matrix('QA-OTHER')[1],matrix('QA-NEW')[1]]),first=W.upsert(rows,report,options);
  const choices=first.conflicts.map(g=>({job:g.job,keep:g.rows[1].index,signature:g.signature}));const out=W.upsert(rows,report,{...options,resolutions:choices});
  assert.deepEqual(out.errors,[]);assert.equal(out.batches.length,4);assert.equal(out.batches.filter(r=>r.erpDuplicateArchive).length,2);
  assert.equal(out.batches.find(r=>r.job==='QA-OTHER').erpDuplicateArchive[0].keptIndex,3);
});
test('reimport does not archive again and later conflict resolution never prunes old history',()=>{
  const rows=duplicates(),{report,choices}=resolve(rows),first=W.upsert(rows,report,{...options,resolutions:choices}).batches;
  const again=W.upsert(first,report,options);assert.equal(again.batches[0].erpDuplicateArchive.length,1);assert.equal(again.changes[0].kind,'unchanged');
  const extra=[...again.batches,{...duplicates()[0]}],nextChoice=resolve(extra,0).choices;
  const next=W.upsert(extra,report,{...options,resolutions:nextChoice});assert.equal(next.batches[0].erpDuplicateArchive.length,2);
  assert.deepEqual(next.batches[0].erpDuplicateArchive[0],first[0].erpDuplicateArchive[0]);
  assert.equal(next.batches[0].erpDuplicateArchive[1].rows[0].batch.erpDuplicateArchive,undefined);
});
test('conflict commit needs both approvals, preserves the ledger and creates exactly one Undo checkpoint',()=>{
  const rows=duplicates(),p=app(rows);p.set('productionLedger',{qa:{job:'QA-DUP',date:'2026-12-02',qty:20}});
  const first=ticket(p),g=first.result.conflicts[0];assert.equal(g.sharedActuals.qty,20);assert.equal(g.rows[1].actuals.produced,25);
  ticket(p,[{job:g.job,keep:1,signature:g.signature}]);const before=p.json('fullState()');
  assert.throws(()=>p.run('window.LineSightWorkOrderBridge.commit(conflictTicket,true)'),/separately/);assert.deepEqual(p.json('fullState()'),before);
  p.run('window.LineSightWorkOrderBridge.commit(conflictTicket,true,{approveConflicts:true})');
  assert.equal(p.json('mps.length'),1);assert.equal(p.json('mps[0].produced'),25);assert.deepEqual(p.json('productionLedger'),before.productionLedger);
  assert.equal(p.json('undoStack.length'),1);assert.equal(p.json('window.LineSightWorkOrderBridge.archives().length'),1);
  assert.equal(p.json('snapshotState().mps[0].erpDuplicateArchive.length'),1);assert.equal(JSON.parse(p.storage.get('ls_planner')).mps.length,1);
  p.run('undoPlan()');assert.deepEqual(p.json('mps'),before.mps);assert.deepEqual(p.json('productionLedger'),before.productionLedger);
});
test('shared production is attributed once to the kept row, not also to archived before-images',()=>{
  const p=app(duplicates().map(({produced,actualDate,productionBaseline,manualProduction,completionByDate,...r})=>r));
  p.set('productionLedger',{qa:{job:'QA-DUP',date:'2026-12-02',qty:20}});
  const g=ticket(p).result.conflicts[0];ticket(p,[{job:g.job,keep:0,signature:g.signature}]);
  p.run('window.LineSightWorkOrderBridge.commit(conflictTicket,true,{approveConflicts:true})');
  assert.equal(p.json('mps[0].produced'),20);assert.equal(p.json('LineSightProduction.facts(mps,productionLedger)').length,1);
  assert.equal(p.json('LineSightProduction.facts(mps,productionLedger)[0].qty'),20);
});
test('legacy scalar actual dates survive repeated renders and one Undo restores duplicate rows',()=>{
  const rows=duplicates().map(r=>({job:r.job,sku:r.sku,date:r.date,line:r.line,qty:r.qty,produced:20,actualDate:'2026-12-02'}));
  const p=app(rows),g=ticket(p).result.conflicts[0],before=p.json('fullState()');ticket(p,[{job:g.job,keep:1,signature:g.signature}]);
  p.run('window.LineSightWorkOrderBridge.commit(conflictTicket,true,{approveConflicts:true});render();render();');
  assert.equal(p.json('undoStack.length'),1);assert.deepEqual(p.json('mps[0].productionBaseline'),{qty:20,date:'2026-12-02'});
  assert.deepEqual(p.json('LineSightProduction.entries(mps[0],productionLedger)'),[{date:'2026-12-02',qty:20}]);
  p.run('undoPlan()');assert.deepEqual(p.json('mps'),before.mps);
});
test('stale plans and failed local writes cannot remove or archive any original row',()=>{
  for(const failure of ['memory','disk','quota']){
    const p=app(),g=ticket(p).result.conflicts[0];ticket(p,[{job:g.job,keep:1,signature:g.signature}]);
    if(failure==='memory')p.run('mps[0].qty++');if(failure==='disk')p.storage.set('ls_planner','changed');
    if(failure==='quota')p.context.localStorage.setItem=()=>{throw Error('quota');};const before=p.json('fullState()');
    assert.throws(()=>p.run('window.LineSightWorkOrderBridge.commit(conflictTicket,true,{approveConflicts:true})'));
    assert.deepEqual(p.json('fullState()'),before);assert.equal(p.json('undoStack.length'),0);
  }
});
test('UI selection is preview-only, requires separate archive approval and cancellation changes nothing',async()=>{
  const p=app(),view=ui(p),before=p.json('fullState()');await view.preview(matrix(),'synthetic.csv');
  assert.match(p.elements.get('mps-preview').innerHTML,/Resolve duplicate Jobs/);assert.equal(p.elements.get('wo-apply').disabled,true);
  await p.elements.get('wo-keep-0-1').onchange();assert.deepEqual(p.json('fullState()'),before);
  p.elements.get('wo-approve').checked=true;p.elements.get('wo-approve').onchange();assert.equal(p.elements.get('wo-apply').disabled,true);
  await p.elements.get('wo-apply').onclick();assert.deepEqual(p.json('fullState()'),before);
  p.elements.get('wo-conflicts-approve').checked=true;p.elements.get('wo-conflicts-approve').onchange();assert.equal(p.elements.get('wo-apply').disabled,false);
  p.elements.get('wo-cancel').onclick();assert.deepEqual(p.json('fullState()'),before);assert.equal(p.elements.get('mps-preview').innerHTML,'');
});
test('UI changing a chosen row resets both approvals and applies only after renewed review',async()=>{
  const p=app(),view=ui(p);await view.preview(matrix(),'synthetic.csv');await p.elements.get('wo-keep-0-1').onchange();
  p.elements.get('wo-approve').checked=true;p.elements.get('wo-conflicts-approve').checked=true;
  await p.elements.get('wo-keep-0-0').onchange();assert.equal(p.elements.get('wo-approve').checked,false);assert.equal(p.elements.get('wo-conflicts-approve').checked,false);
  p.elements.get('wo-approve').checked=true;p.elements.get('wo-conflicts-approve').checked=true;
  await p.elements.get('wo-apply').onclick();assert.equal(p.json('mps.length'),1);assert.equal(p.json('mps[0].dueDate'),'2026-11-04');
  view.renderForecast();assert.match(p.elements.get('mps-forecast-view').innerHTML,/Download full archive JSON/);
  assert.match(p.elements.get('mps-forecast-view').innerHTML,/Archived duplicate/);assert.match(p.elements.get('mps-forecast-view').innerHTML,/Manual: 25/);
});
test('conflict and archive tables escape imported values and have bounded keyboard-scrollable containers',async()=>{
  const rows=duplicates().map(r=>({...r,job:'<svg onload=evil>',status:'<img onerror=evil>'})),p=app(rows),view=ui(p);
  await view.preview(matrix('<svg onload=evil>'),'<img>.csv');const html=p.elements.get('mps-preview').innerHTML;
  assert.doesNotMatch(html,/<svg onload|<img/);assert.match(html,/&lt;svg/);assert.match(html,/<fieldset>/);assert.match(html,/tabindex="0"/);
  const theme=fs.readFileSync(path.join(__dirname,'../src/planner-theme.css'),'utf8');assert.match(theme,/\.wo-conflict-scroll\{[^}]*max-width:100%[^}]*overflow:auto/);
});
test('work order calculation and UI assets share a cache-busted release version',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../linesight_monthly_planner14.html'),'utf8');
  assert.equal(html.match(/work-orders\.js\?v=([^" ]+)/)[1],html.match(/work-orders-ui\.js\?v=([^" ]+)/)[1]);
});
test('full archive JSON export retains original rows and does not change planning data',async()=>{
  const p=app(),g=ticket(p).result.conflicts[0];ticket(p,[{job:g.job,keep:1,signature:g.signature}]);
  p.run('window.LineSightWorkOrderBridge.commit(conflictTicket,true,{approveConflicts:true})');const before=p.json('fullState()');
  let blob,clicked=false,revoked=false;const anchor={click(){clicked=true;}};
  p.context.Blob=Blob;p.context.URL={createObjectURL(value){blob=value;return 'blob:synthetic';},revokeObjectURL(){revoked=true;}};
  p.context.document.createElement=()=>anchor;p.run('window.LineSightWorkOrderBridge.exportArchive()');
  const data=JSON.parse(await blob.text());assert.equal(data.format,'linesight-work-order-conflicts');assert.equal(data.archives[0].rows.length,2);
  assert.equal(data.archives[0].rows[1].batch.manualProduction.qty,25);assert.equal(clicked,true);assert.equal(revoked,true);
  assert.equal(anchor.download,'linesight_work_order_conflict_archive.json');assert.deepEqual(p.json('fullState()'),before);
});
