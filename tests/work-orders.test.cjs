const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const W=require('../src/work-orders.js');
const {planner}=require('./helpers/planner.cjs');
const headers=['','Work Order','Assembly','WO Status','UOM','Start','Complet.','Remain.','Planned Start Date','Start Date','Completion Date','Machine line','Manufacturing Dep','Shift','Order Pirority'];
const source=(overrides={})=>headers.map(h=>({'':'','Work Order':'QA-1',Assembly:'QA_NLC','WO Status':'Planned',UOM:'ea',Start:100,'Complet.':0,'Remain.':100,'Planned Start Date':'03-12-2026','Start Date':'03-12-2026','Completion Date':'03-12-2026','Machine line':'CFC-L1','Manufacturing Dep':'CFC',Shift:'S1','Order Pirority':1,...overrides})[h]);
const report=(...rows)=>W.parse([headers,...(rows.length?rows:[source()])]);
const options={asOf:'2026-12-02',source:'synthetic-work-orders.csv',at:'2026-12-02T10:00:00Z'};
const item=(index,overrides={})=>({index,job:'QA-'+index,line:'Line1',release:'2026-12-03',planned:'2026-12-03',remaining:100,load:100,...overrides});
const schedule=(items,capacity,extra={})=>W.forecast(items,{Line1:capacity},{from:'2026-12-03',days:7,...extra}).rows;

test('work-order CSV ignores its empty leading header and preserves separate snapshot facts',()=>{
  const parsed=report(source({Start:150,'Complet.':50,'Remain.':100}));assert.deepEqual(parsed.errors,[]);
  const r=parsed.rows[0];assert.equal(r.job,'QA-1');assert.equal(r.line,'Line1');assert.equal(r.qty,150);assert.equal(r.erp.completed,50);assert.equal(r.erp.remaining,100);
  assert.equal(r.erp.completionDate,'03-12-2026');assert.equal(r.date,'2026-12-03');assert.equal(r.dueDate,undefined);assert.equal(r.produced,undefined);assert.equal(r.actualDate,undefined);
});
test('missing lines and shifts are retained as unallocated, never skipped',()=>{
  const parsed=report(source({'Machine line':'',Shift:''}));assert.equal(parsed.rows.length,1);assert.deepEqual(parsed.errors,[]);assert.equal(parsed.rows[0].unalloc,true);assert.equal(parsed.rows[0].line,'');
});
test('all eight ERP lines map explicitly and unknown labels stay unallocated',()=>{
  for(let n=1;n<=8;n++)assert.equal(report(source({'Machine line':'CFC-L'+n})).rows[0].line,'Line'+n);
  const p=report(source({'Machine line':'Mystery'}));assert.equal(p.rows[0].unalloc,true);assert.equal(p.warnings.length,1);
});
test('duplicate Jobs block an import even when SKU and quantities agree',()=>{
  const parsed=report(source(),source());assert.match(parsed.errors.join(' '),/duplicate Work Order/);assert.deepEqual(W.upsert([],parsed,options).batches,[]);
});
test('missing required headers, empty reports and duplicate named headers block imports',()=>{
  assert.ok(W.parse([headers.slice(0,7),source().slice(0,7)]).errors.length);
  assert.ok(W.parse([headers]).errors.length);
  assert.ok(W.parse([[...headers,'Start'],[...source(),100]]).errors.some(e=>/Duplicate column/.test(e)));
});
test('DD-MM-YYYY dates are strict and completion date is not promoted to a due date',()=>{
  assert.equal(W.date('02-12-2026'),'2026-12-02');assert.equal(W.date('31-02-2026'),null);
  assert.match(report(source({'Planned Start Date':'31-02-2026'})).errors.join(' '),/invalid Planned/);
  const parsed=report(source({'Completion Date':'not reliable'}));assert.deepEqual(parsed.errors,[]);assert.equal(parsed.rows[0].erp.completionDate,'not reliable');
});
test('unit, department and noninteger/negative/missing quantities cannot be silently accepted',()=>{
  for(const field of [{UOM:'kg'},{'Manufacturing Dep':'GAS'},{Start:1.5},{'Remain.':-1},{'Complet.':''}])assert.ok(report(source(field)).errors.length,JSON.stringify(field));
});
test('reported remainder is retained when scrap or other business rules prevent simple reconciliation',()=>{
  const parsed=report(source({'Remain.':90}));assert.deepEqual(parsed.errors,[]);assert.equal(parsed.rows[0].erp.remaining,90);assert.equal(parsed.warnings.length,1);
});
test('Job prefix and numeric SKU are normalized; distinct identifier casing is not collapsed',()=>{
  const p=report(source({'Work Order':'Work Order # QA-1',Assembly:123}),source({'Work Order':'qa-1'}));assert.deepEqual(p.errors,[]);assert.equal(p.rows[0].job,'QA-1');assert.equal(p.rows[0].sku,'123_NLC');
});
test('reimport is idempotent and a cross-month change moves one order rather than duplicating it',()=>{
  const initial=W.upsert([],report(),options).batches;
  const repeated=W.upsert(initial,report(),options);assert.equal(repeated.batches.length,1);assert.equal(repeated.changes[0].kind,'unchanged');
  const moved=W.upsert(initial,report(source({'Planned Start Date':'04-01-2027','Machine line':'CFC-L2'})),{...options,asOf:'2026-12-03'});
  assert.equal(moved.batches.length,1);assert.equal(moved.batches[0].date,'2027-01-04');assert.equal(moved.batches[0].line,'Line2');assert.equal(moved.batches[0].erpWorkOrder.history.length,1);
  assert.equal(moved.batches[0].erpWorkOrder.firstSeen.date,'2026-12-03');assert.equal(initial[0].date,'2026-12-03');
});
test('ERP refresh preserves dated completions, manual corrections and explicit manual due dates',()=>{
  const old={date:'2026-12-03',line:'Line1',sku:'QA_NLC',qty:100,job:'QA-1',dueDate:'2026-12-05',actualDate:'2026-12-03',produced:20,completionByDate:{a:{date:'2026-12-03',qty:20}},manualProduction:{qty:25,date:'2026-12-03'}};
  const next=W.upsert([old],report(source({Start:150,'Complet.':50,'Remain.':100})),options).batches[0];
  for(const key of ['dueDate','produced','actualDate','completionByDate','manualProduction'])assert.deepEqual(next[key],old[key]);assert.equal(next.qty,150);assert.equal(next.erpWorkOrder.completed,50);
});
test('same Job with conflicting SKU or multiple existing rows blocks refresh without mutation',()=>{
  const initial=W.upsert([],report(),options).batches;
  assert.ok(W.upsert(initial,report(source({Assembly:'OTHER_NLC'})),options).errors.length);
  const dup=[...initial,{...initial[0]}];assert.deepEqual(W.upsert(dup,report(),options).batches,dup);
});
test('orders omitted from a later export are retained and explicitly marked not-seen',()=>{
  const initial=W.upsert([],report(source(),source({'Work Order':'QA-2'})),options).batches;
  const next=W.upsert(initial,report(),options);assert.equal(next.batches.length,2);assert.equal(next.batches.find(r=>r.job==='QA-2').erpWorkOrder.missingFromLatest,true);assert.equal(next.changes.filter(c=>c.kind==='not-seen').length,1);
});
test('an older snapshot cannot overwrite or flag newer retained orders',()=>{
  const initial=W.upsert([],report(),options).batches;
  const stale=W.upsert(initial,report(source({'Work Order':'QA-2'})),{...options,asOf:'2026-12-01'});assert.ok(stale.errors.length);assert.deepEqual(stale.batches,initial);
});
test('forecast consumes only remaining workload and does not change inputs',()=>{
  const inputs=[item(0,{remaining:40,load:40}),item(1,{remaining:70,load:70})],before=JSON.stringify(inputs);
  const result=schedule(inputs,{'2026-12-03':100,'2026-12-04':100});assert.equal(result[0].date,'2026-12-03');assert.equal(result[1].date,'2026-12-04');assert.equal(JSON.stringify(inputs),before);
});
test('forecast crosses months and skips zero-capacity shutdowns/weekends',()=>{
  const result=schedule([item(0,{release:'2026-12-31',load:150})],{'2026-12-31':100,'2027-01-01':0,'2027-01-02':0,'2027-01-04':100},{from:'2026-12-31',days:6});assert.equal(result[0].date,'2027-01-04');
});
test('forecast respects release dates and shares daily capacity between queued batches',()=>{
  const result=schedule([item(0,{release:'2026-12-04',load:40}),item(1,{load:30})],{'2026-12-03':100,'2026-12-04':100});assert.equal(result[0].date,'2026-12-04');assert.equal(result[1].date,'2026-12-03');
});
test('in-process work leads the ready queue; sequence and priority order the rest',()=>{
  const result=schedule([item(0,{seq:1}),item(1,{inProcess:true}),item(2,{seq:2,priority:1})],{'2026-12-03':100,'2026-12-04':100,'2026-12-05':100});assert.equal(result[1].date,'2026-12-03');assert.equal(result[0].date,'2026-12-04');assert.equal(result[2].date,'2026-12-05');
});
test('unallocated and no-open-work outcomes do not invent completion dates',()=>{
  const result=schedule([item(0,{line:'',unalloc:true}),item(1,{remaining:0,load:0})],{'2026-12-03':100});assert.equal(result[0].code,'unallocated');assert.equal(result[1].code,'no-open-work');assert.equal(result[1].date,null);
});
test('missing workload blocks subsequent orders on the same line but not another line',()=>{
  const result=W.forecast([item(0,{load:null}),item(1),item(2,{line:'Line2'})],{Line1:{'2026-12-03':1000},Line2:{'2026-12-03':100}},{from:'2026-12-03',days:2}).rows;assert.equal(result[0].code,'review');assert.equal(result[1].code,'review');assert.equal(result[1].date,null);assert.equal(result[2].date,'2026-12-03');
});
test('no capacity, insufficient capacity and invalid forecast controls remain explicit',()=>{
  assert.equal(schedule([item(0)],{})[0].code,'horizon');assert.equal(schedule([item(0)],{'2026-12-03':50})[0].date,null);
  assert.throws(()=>W.forecast([],{}, {from:'bad',days:2}));assert.throws(()=>W.forecast([],{}, {from:'2026-12-03',days:1000}));
});

function configured(){
  const p=planner();p.set('lineBase',[{name:'Line1',cap:100,pg:'soda',oee:100,actS:[true,false]}]);p.set('lineOvr',{});p.set('skus',[{code:'QA_NLC',pg:'soda',stdMin:0.6}]);
  p.set('curDate',new Date(2026,11,1));p.run("syncLines();document.getElementById('shifts').value=2;document.getElementById('shiftlen').value=8;document.getElementById('days').value=5;document.getElementById('oee').value=100;mpsForecastFrom='2026-12-03';mpsForecastDays=90;");
  return p;
}
test('application forecast reuses active shifts, OEE and explicit shutdowns without mutating saved state',()=>{
  const p=configured();p.set('mps',W.upsert([],report(source({Start:1500,'Complet.':500,'Remain.':1000})),options).batches);
  p.set('calEvents',{'2026-12-04':{label:'QA maintenance',type:'maintenance'}});const before=p.json('fullState()');
  const result=p.json('mpsForecastData().rows');assert.equal(result[0].date,'2026-12-07');assert.deepEqual(p.json('fullState()'),before);
  p.run('lineBase[0].actS[1]=true;_calendarMemo={};');assert.equal(p.json('mpsForecastData().rows')[0].date,'2026-12-03');
});
test('application forecast follows month-specific lines and all-month workload, not just visible batches',()=>{
  const p=configured();p.set('lineOvr',{'2027-0':[{name:'Line1',cap:200,oee:100,actS:[true,true]}]});p.run("mpsForecastFrom='2026-12-31';mpsForecastDays=90;");
  const batches=W.upsert([],report(source({'Planned Start Date':'01-12-2026',Start:4000,'Remain.':4000})),options).batches;p.set('mps',batches);
  const result=p.json('mpsForecastData().rows')[0];assert.equal(result.date,'2027-01-04');
});
test('estimates never create due dates, actual dates, ledger facts or adherence credit',()=>{
  const p=configured();p.set('mps',W.upsert([],report(),options).batches);const before=p.json('productionMonth()');p.run('mpsForecastData()');
  assert.equal(p.json('mps[0]').dueDate,undefined);assert.equal(p.json('mps[0]').actualDate,undefined);assert.deepEqual(p.json('productionLedger'),{});assert.deepEqual(p.json('productionMonth()'),before);
});
test('application forecasts stale/ambiguous/terminal ERP rows as review, not known empty capacity',()=>{
  for(const mutation of [r=>r.erpWorkOrder.missingFromLatest=true,r=>r.erpWorkOrder.status='Closed',r=>r.erpWorkOrder.status='Mystery',r=>r.erpWorkOrder.asOf='2026-12-03']){
    const p=configured(),rows=W.upsert([],report(),options).batches;mutation(rows[0]);p.set('mps',rows);assert.equal(p.json('mpsForecastData().rows')[0].code,'review');
  }
});
test('units, standard minutes and runtime bases consistently scale remaining work',()=>{
  const p=configured();p.set('mps',[{date:'2026-12-03',job:'QA-1',sku:'QA_NLC',line:'Line1',qty:2000,runMin:1200,erpWorkOrder:{remaining:400,status:'In Process',asOf:'2026-12-02'}}]);
  for(const basis of ['units','min','runtime']){p.set('mpsBasis',basis);assert.equal(p.json('mpsForecastData().rows')[0].date,'2026-12-03');}
});
test('ERP queue excludes old legacy plans by default instead of double-counting their outstanding load',()=>{
  const p=configured(),erp=W.upsert([],report(),options).batches;
  p.set('mps',[{date:'2026-11-02',job:'LEGACY',sku:'QA_NLC',line:'Line1',qty:100000},...erp]);
  const forecast=p.json('mpsForecastData()');assert.equal(forecast.scope,'erp');assert.equal(forecast.rows[0].code,'excluded');assert.equal(forecast.rows[1].date,'2026-12-03');
  p.set('mpsForecastScope','all');assert.equal(p.json('mpsForecastData().rows')[1].date,null);
});
test('invalid forecast controls cannot leave the view in a broken persisted selection',()=>{
  const p=configured();assert.throws(()=>p.run("window.LineSightWorkOrderBridge.setForecast('2026-12-03',10000,'all')"));assert.equal(p.json('mpsForecastDays'),90);
});
test('ERP preview classifies from Masterdata and commit remains Undo/cloud compatible',()=>{
  const p=configured();p.context.fixtureReport=report();p.context.fixtureOptions=options;
  p.run("var woTicket=window.LineSightWorkOrderBridge.preview(fixtureReport,fixtureOptions,{'QA_NLC':{group:'Bottles',name:'QA bottle',conflicts:[]}});");
  assert.deepEqual(p.json('woTicket.unclassified'),[]);assert.equal(p.json('woTicket.nextSkus[0]').pg,'bottle');
  p.run('render=()=>{};schedulePush=()=>{};window.LineSightWorkOrderBridge.commit(woTicket,true);');assert.equal(p.json('mps').length,1);assert.equal(JSON.parse(p.storage.get('ls_planner')).mps.length,1);
  assert.equal(p.json('snapshotState().mps[0].erpWorkOrder').asOf,'2026-12-02');
});
test('work-order commit refuses stale previews and failed local writes without changing memory',()=>{
  for(const failure of ['stale','quota']){
    const p=configured();p.context.fixtureReport=report();p.context.fixtureOptions=options;p.run('var woTicket=window.LineSightWorkOrderBridge.preview(fixtureReport,fixtureOptions,{});');
    if(failure==='stale')p.run('skus.push({code:"OTHER_NLC"});');else p.context.localStorage.setItem=()=>{throw Error('quota');};
    assert.throws(()=>p.run('window.LineSightWorkOrderBridge.commit(woTicket,true)'));assert.deepEqual(p.json('mps'),[]);
  }
});
test('one Undo restores the plan before an ERP refresh, not a derived-status-only checkpoint',()=>{
  const p=configured();p.context.fixtureReport=report();p.context.fixtureOptions=options;
  p.run('render=()=>{reconcileProduction();save();};schedulePush=()=>{};lastPlanState=JSON.stringify(fullState());var woTicket=window.LineSightWorkOrderBridge.preview(fixtureReport,fixtureOptions,{});window.LineSightWorkOrderBridge.commit(woTicket,true);');
  assert.equal(p.json('undoStack.length'),1);assert.equal(p.json('mps.length'),1);p.run('undoPlan()');assert.equal(p.json('mps.length'),0);
});
function attachUI(p){
  p.context.window.LineSightWorkOrders=p.context.LineSightWorkOrders;p.context.window.LineSightProduction=p.context.LineSightProduction;
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/work-orders-ui.js'),'utf8'),p.context);return p.context.window.LineSightWorkOrderUI;
}
test('forecast UI filters, resets, paginates and exports the same full selected population',()=>{
  const p=configured();p.set('mps',Array.from({length:55},(_,i)=>({date:'2026-12-03',line:i%2?'':'Line1',unalloc:!!(i%2),job:'QA-'+i,sku:'QA_NLC',qty:100})));const ui=attachUI(p);
  assert.match(p.elements.get('mps-forecast-view').innerHTML,/Page 1 \/ 2/);assert.equal(ui.csvRows().length,56);
  p.elements.get('wo-forecast-status').onchange({target:{value:'unallocated'}});assert.equal(ui.csvRows().length,28);
  p.elements.get('wo-forecast-reset').onclick();assert.equal(ui.csvRows().length,56);
  p.elements.get('wo-forecast-search').value='QA-54';p.elements.get('wo-forecast-find').onclick();assert.equal(ui.csvRows().length,2);
});
test('ERP UI requires approval and rechecks changed Masterdata before applying',async()=>{
  const p=configured();let current={status:'ready',master:{'QA_NLC':{group:'Bottles',conflicts:[]}},source:{source:'synthetic-master.csv'}};
  p.context.window.LineSightTowerUI={getDemandReference:async()=>current};const ui=attachUI(p);await ui.preview([headers,source()],'synthetic.csv');
  await p.elements.get('wo-apply').onclick();assert.deepEqual(p.json('mps'),[]);
  p.elements.get('wo-approve').checked=true;current={...current,master:{'QA_NLC':{group:'Rental',conflicts:[]}}};await p.elements.get('wo-apply').onclick();assert.deepEqual(p.json('mps'),[]);assert.match(p.elements.get('work-order-message').textContent,/Masterdata changed/);
});
test('source strings are escaped in both forecast and import review',async()=>{
  const p=configured();p.set('mps',[{date:'2026-12-03',job:'<img onerror=evil>',sku:'QA_NLC',line:'Line1',qty:100}]);const ui=attachUI(p);
  assert.doesNotMatch(p.elements.get('mps-forecast-view').innerHTML,/<img onerror/);assert.match(p.elements.get('mps-forecast-view').innerHTML,/&lt;img/);
  await ui.preview([headers,source({'Work Order':'<svg onload=evil>'})],'<img>.csv');assert.doesNotMatch(p.elements.get('mps-preview').innerHTML,/<svg onload|<img>/);
});
test('the real MPS file reader preserves ambiguous European CSV dates before schema parsing',()=>{
  const p=configured(),csv=[headers,source({'Planned Start Date':'01-12-2026','Start Date':'02-12-2026'})].map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\r\n');
  const bytes=new TextEncoder().encode(csv);let captured;
  p.context.XLSX=require('../vendor/xlsx.full.min.js');
  p.context.FileReader=class{readAsArrayBuffer(){this.onload({target:{result:bytes.buffer}});}};
  p.context.window.LineSightWorkOrderUI={cancel(){},preview(matrix){captured=W.parse(matrix);}};
  p.run("mpsFile({name:'synthetic.csv',size:500})");assert.deepEqual(captured.errors,[]);assert.equal(captured.rows[0].date,'2026-12-01');assert.equal(captured.rows[0].erp.startDate,'2026-12-02');
});
