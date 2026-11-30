const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const R=require('../src/production-reconciliation.js');
const O=require('../src/operations-overview.js');
const T=require('../src/control-tower.js');
const {planner}=require('./helpers/planner.cjs');
const {towerUI}=require('./helpers/control-tower.cjs');
const scope={start:'2026-11-01',end:'2026-11-30',asOf:'2026-11-26'};
const batch=(extra={})=>({index:0,job:'QA1',sku:'QA_NLC',date:'2026-11-02',dueDate:'2026-11-04',line:'Line1',qty:100,load:100,...extra});
const transaction=(extra={})=>({id:'ID1',job:'QA1',sku:'QA_NLC',date:'2026-11-03',qty:100,department:T.CFC,line:'CFC-L1',...extra});
const source={source:'synthetic-transactions.xlsx',at:'2026-11-26T10:00:00Z'};
const erp=(rows,extra={})=>R.aggregate(rows,{asOf:scope.asOf,source,...extra});
const reconcile=(batches=[batch()],records=[transaction()],ledger={},extra={})=>R.build(batches,ledger,erp(records,extra),scope);
const model=(batches,records,ledger={})=>O.build({...scope,today:scope.asOf,focus:scope.asOf,batches,ledger,calendars:[],erp:{status:'ready',groups:[],imports:{},reconciliation:erp(records)}});

test('reconciliation matches exact Job plus SKU, not SKU alone, and normalizes Work Order prefixes',()=>{
  const rows=[transaction({job:'Work Order #QA1',sku:'100_NLC'}),transaction({id:'ID2',job:'OTHER',sku:'100_NLC',qty:900})];
  const r=reconcile([batch({sku:100})],rows).rows[0];assert.equal(r.erpQty,100);assert.equal(r.erpRecords,1);assert.equal(r.matchCode,'matched');assert.equal(r.productionCode,'completed');
});
test('ERP completion stays confirmed when the planned due date is missing',()=>{
  const m=model([batch({dueDate:''})],[transaction()]);const r=m.reconciliation.rows[0];assert.equal(r.productionCode,'completed');assert.equal(r.erpQty,100);assert.equal(r.remaining,0);assert.ok(r.issues.some(i=>i.code==='missing-due'));assert.equal(r.timing,'Due date missing');assert.equal(m.totals.overdue,0);const signal=m.exceptions.find(e=>e.signal==='Due date missing');assert.equal(signal.production,'Completed — ERP confirmed');assert.doesNotMatch(signal.signal,/ambiguous/);
});
test('an ERP transaction below plan is partial, not proof that the whole batch is complete',()=>{
  const m=model([batch()],[transaction({qty:40})]);const r=m.reconciliation.rows[0];assert.equal(r.productionCode,'partial');assert.equal(r.erpQty,40);assert.equal(r.remaining,60);assert.equal(r.variance,-60);assert.equal(m.totals.overdue,1);assert.match(m.exceptions.find(e=>e.type==='overdue').signal,/quantity below plan/);
});
test('no matching ERP record remains unknown and past-due wording does not assert no production',()=>{
  const m=model([batch()],[transaction({job:'OTHER'})]);const r=m.reconciliation.rows[0];assert.equal(r.erpQty,null);assert.equal(r.productionCode,'unconfirmed');assert.equal(r.matchCode,'not-found');const q=m.exceptions.find(e=>e.type==='overdue');assert.match(q.signal,/confirmation missing/);assert.match(q.detail,/not proof/);
});
test('a dated ERP net zero is distinguishable from no ERP confirmation',()=>{
  const r=reconcile([batch()],[transaction({qty:0})]).rows[0];assert.equal(r.erpQty,0);assert.equal(r.productionCode,'zero');assert.equal(r.matchCode,'matched');assert.equal(r.remaining,100);
});
test('unique Internal IDs are counted once across repeated exports and signed reversals reopen completion',()=>{
  const rows=[transaction(),transaction(),transaction({id:'ID2',qty:-20,date:'2026-11-05'})];const r=reconcile([batch()],rows).rows[0];assert.equal(r.erpQty,80);assert.equal(r.erpRecords,2);assert.equal(r.productionCode,'partial');assert.equal(r.actualDate,'');assert.equal(r.remaining,20);
});
test('conflicting duplicate Internal IDs block trusted ERP quantities rather than choosing a first value',()=>{
  const r=reconcile([batch()],[transaction(),transaction({qty:999})]).rows[0];assert.equal(r.erpQty,null);assert.equal(r.matchCode,'erp-conflict');assert.match(r.detail,/Conflicting ERP/);
});
test('negative net ERP quantities remain signed and are not labelled completed',()=>{
  const r=reconcile([batch()],[transaction({qty:-5})]).rows[0];assert.equal(r.erpQty,-5);assert.equal(r.productionCode,'reversal');assert.equal(r.variance,-105);assert.equal(r.remaining,105);
});
test('actuals before the plan month are retained while records after the cutoff are excluded',()=>{
  const r=reconcile([batch()],[transaction({date:'2026-10-30',qty:50}),transaction({id:'ID2',date:'2026-11-03',qty:50}),transaction({id:'ID3',date:'2026-11-27',qty:999})]).rows[0];assert.equal(r.erpQty,100);assert.equal(r.lastErpDate,'2026-11-03');assert.equal(r.actualDate,'2026-11-03');assert.equal(r.erpRecords,2);assert.equal(r.productionCode,'completed');
});
test('completion date follows cumulative signed production rather than the most recent transaction',()=>{
  const r=reconcile([batch()],[transaction({qty:100}),transaction({id:'ID2',date:'2026-11-07',qty:-50}),transaction({id:'ID3',date:'2026-11-10',qty:50}),transaction({id:'ID4',date:'2026-11-12',qty:10})]).rows[0];assert.equal(r.actualDate,'2026-11-10');assert.equal(r.lastErpDate,'2026-11-12');assert.equal(r.timing,'Completed after due date');
});
test('duplicate plan Jobs are grouped for inspection without summing plan rows or allocating ERP actuals twice',()=>{
  const plans=[batch(),batch({index:1,date:'2026-11-05',qty:100})],before=structuredClone(plans),r=reconcile(plans).rows[0];assert.equal(r.planRows,2);assert.equal(r.plannedQty,null);assert.deepEqual(r.planQuantities,[100,100]);assert.equal(r.erpQty,100);assert.equal(r.productionCode,'recorded');assert.equal(r.matchCode,'duplicate-plan');assert.equal(r.remaining,null);assert.equal(reconcile(plans).rows.length,1);assert.deepEqual(plans,before);
});
test('same Job with different planned SKUs is flagged rather than allocating a Job-only MPS ledger',()=>{
  const plans=[batch(),batch({index:1,sku:'OTHER_NLC'})],r=reconcile(plans).rows;assert.equal(r.length,2);assert.equal(r[0].erpQty,100);assert.equal(r[0].matchCode,'duplicate-plan');assert.equal(r[1].erpQty,null);assert.equal(r[0].plannerQty,null);
});
test('a duplicate Job outside the selected month still prevents automatic per-row allocation',()=>{
  const r=reconcile([batch(),batch({index:1,date:'2026-12-02'})]).rows[0];assert.equal(r.matchCode,'duplicate-plan');assert.equal(r.planRows,2);assert.deepEqual(r.indexes,[0]);
});
test('prefix-only Job aliases are still duplicate plan rows and cannot become verified overdue quantities',()=>{
  const m=model([batch(),batch({index:1,job:'Work Order #QA1'})],[transaction()]);assert.equal(m.totals.overdue,0);assert.equal(m.reconciliation.rows.length,1);assert.match(m.reconciliation.rows[0].timing,/unavailable/);assert.ok(m.exceptions.some(e=>e.signal==='Duplicate Job in plan'));
});
test('a Job found for another SKU is shown as a matching issue, never a confirmed completion',()=>{
  const r=reconcile([batch()],[transaction({sku:'OTHER_NLC'})]).rows[0];assert.equal(r.erpQty,null);assert.equal(r.matchCode,'sku-mismatch');assert.deepEqual(r.otherSkus,['OTHER_NLC']);assert.match(r.detail,/OTHER_NLC/);
});
test('a Job-only legacy MPS actual cannot hide a SKU mismatch or create known remaining ERP units',()=>{
  const m=model([batch({produced:100,actualDate:'2026-11-03'})],[transaction({sku:'OTHER_NLC'})]);assert.equal(m.reconciliation.rows[0].erpQty,null);assert.equal(m.reconciliation.rows[0].productionCode,'unconfirmed');const q=m.exceptions.find(e=>e.type==='overdue');assert.match(q.signal,/confirmation missing/);assert.equal(q.remaining,null);assert.ok(m.exceptions.some(e=>/another SKU/.test(e.signal)));
});
test('department mismatches are visible and an explicit all-departments scope can resolve them',()=>{
  const records=[transaction({department:'NLC Production WIP GAS'})];const r=reconcile([batch()],records).rows[0];assert.equal(r.erpQty,null);assert.equal(r.matchCode,'department');assert.deepEqual(r.outsideDepartments,['NLC Production WIP GAS']);assert.equal(reconcile([batch()],records,{}, {department:''}).rows[0].productionCode,'completed');
});
test('an invalid record outside the selected department cannot invalidate a valid CFC match',()=>{
  const r=reconcile([batch()],[transaction(),transaction({id:'ID2',department:'NLC Production WIP GAS',qty:NaN})]).rows[0];assert.equal(r.erpQty,100);assert.equal(r.matchCode,'matched');
});
test('a non-finite ERP aggregate cannot falsely confirm completion',()=>{
  const r=reconcile([batch()],[transaction({qty:1e308}),transaction({id:'ID2',qty:1e308})]).rows[0];assert.equal(r.erpQty,null);assert.equal(r.matchCode,'erp-conflict');
});
test('missing, loading and unavailable ERP sources cannot appear as zero production or ERP confirmed',()=>{
  for(const status of ['loading','missing','unavailable']){const r=R.build([batch({produced:100,actualDate:'2026-11-03'})],{}, {status},scope).rows[0];assert.equal(r.erpQty,null);assert.equal(r.productionCode,'unavailable');assert.equal(r.plannerQty,100);}
  assert.equal(R.aggregate([],{asOf:scope.asOf}).status,'missing');
});
test('ERP facts and MPS actuals remain separate and differences do not mutate either source',()=>{
  const plans=[batch({produced:80,actualDate:'2026-11-03'})],records=[transaction()],ledger={},before=structuredClone({plans,records,ledger});const r=reconcile(plans,records,ledger).rows[0];assert.equal(r.erpQty,100);assert.equal(r.plannerQty,80);assert.equal(r.syncCode,'different');assert.equal(r.productionCode,'completed');assert.deepEqual({plans,records,ledger},before);
});
test('ERP dated facts override undated legacy status for queue interpretation without changing MPS charts',()=>{
  const m=model([batch({produced:100})],[transaction()]);assert.equal(m.totals.overdue,0);assert.equal(m.reconciliation.rows[0].productionCode,'completed');assert.ok(!m.exceptions.some(e=>e.signal==='MPS completion date missing'));assert.ok(m.exceptions.some(e=>e.signal==='MPS / ERP actuals differ'));assert.equal(m.week.actual,null);
});
test('manual MPS corrections and pending shared updates are qualified rather than overwritten',()=>{
  const b=batch({manualProduction:{qty:80,date:'2026-11-03'}}),r=reconcile([b]).rows[0];assert.equal(r.erpQty,100);assert.equal(r.plannerQty,80);assert.match(r.sync,/manual/);assert.equal(reconcile([batch()], [transaction()],{}, {pending:true}).rows[0].syncCode,'pending');
});
test('ERP overview exposes only aggregates for requested Jobs and preserves source provenance and privacy',()=>{
  const state={master:{items:{},issues:[]},stock:[],watch:[],transactions:[transaction(),transaction({id:'ID2',job:'OTHER'})],imports:{transactions:source}};const before=structuredClone(state),o=O.erp(state,{asOf:scope.asOf,jobs:['QA1']});assert.equal(o.reconciliation.pairs.length,1);assert.equal(o.reconciliation.source.source,source.source);assert.equal(o.transactions,undefined);assert.equal(o.reconciliation.pairs[0].id,undefined);assert.deepEqual(state,before);
});
test('Job drill-down intersects Job, SKU, department and cutoff rather than showing all SKU production',()=>{
  const rows=[transaction(),transaction({id:'ID2',job:'OTHER'}),transaction({id:'ID3',sku:'OTHER_NLC'}),transaction({id:'ID4',date:'2026-11-27'})];const r=T.production(rows,{}, {job:'Work Order #QA1',sku:'QA_NLC',department:T.CFC,to:scope.asOf});assert.equal(r.rows.length,1);assert.equal(r.units,100);
});

function overviewUI(plans,records){
  const p=planner();p.set('curDate',new Date(2026,10,1));p.set('mps',plans);p.context.window.LineSightOverview=p.run('LineSightOverview');
  const state={master:{items:{},issues:[]},stock:[],watch:[],transactions:records,imports:{transactions:source}};
  p.context.window.LineSightTowerUI={getOverview:options=>O.erp(state,options)};p.context.exported=[];p.run('downloadCSV=(rows,name)=>exported.push({rows,name})');
  const before=p.json('fullState()');vm.runInContext(fs.readFileSync(path.join(__dirname,'..','src','operations-overview-ui.js'),'utf8'),p.context);
  p.elements.get('ops-focus').onchange({target:{value:scope.asOf}});return {p,before,html:()=>p.elements.get('panel-overview').innerHTML,export(){p.elements.get('ops-recon-export').onclick();return p.context.exported.at(-1).rows;}};
}
test('reconciliation UI separates ERP production and plan issues, escapes input, and never writes plan storage',()=>{
  const u=overviewUI([batch({job:'<img>',dueDate:''})],[transaction({job:'<img>'})]);assert.match(u.html(),/Production reconciliation/);assert.match(u.html(),/Completed — ERP confirmed/);assert.match(u.html(),/Due date missing/);assert.doesNotMatch(u.html(),/<img>|Missing \/ ambiguous data/);assert.match(u.html(),/&lt;img&gt;/);assert.deepEqual(u.p.json('fullState()'),u.before);assert.equal(u.p.storage.size,0);
});
test('reconciliation search/status filters and CSV use the same full selection and reset restores All',()=>{
  const u=overviewUI([batch(),batch({index:1,job:'QA2',sku:'B_NLC'}),batch({index:2,job:'QA3',sku:'C_NLC'})],[transaction(),transaction({id:'ID2',job:'QA2',sku:'B_NLC',qty:20})]);
  u.p.elements.get('ops-recon-filter').onchange({target:{value:'partial'}});let rows=u.export();assert.equal(rows.at(-1)[0],'QA2');assert.equal(rows.filter(r=>r[0]==='QA1').length,0);assert.match(u.html(),/1 of 3 Job/);
  u.p.elements.get('ops-recon-reset').onclick();u.p.elements.get('ops-recon-search').onchange({target:{value:'qa3'}});rows=u.export();assert.equal(rows.at(-1)[0],'QA3');assert.equal(rows.at(-1)[8],'');u.p.elements.get('ops-recon-reset').onclick();assert.match(u.html(),/3 of 3 Job/);
});
test('the explicit Search button applies the current input value',()=>{
  const u=overviewUI([batch(),batch({index:1,job:'QA2'})],[transaction()]);u.p.elements.get('ops-recon-search').value='QA2';u.p.elements.get('ops-recon-apply-search').onclick();const rows=u.export();assert.equal(rows.at(-1)[0],'QA2');assert.equal(rows.filter(r=>r[0]==='QA1').length,0);
});
test('pagination bounds rendered reconciliation rows but CSV keeps every filtered group',()=>{
  const plans=Array.from({length:65},(_,i)=>batch({index:i,job:'QA'+i})),u=overviewUI(plans,[]);assert.match(u.html(),/Page 1 \/ 2/);assert.equal(u.export().filter(r=>/^QA\d/.test(r[0])).length,65);u.p.elements.get('ops-recon-next').onclick();assert.match(u.html(),/Page 2 \/ 2/);assert.equal(u.export().filter(r=>/^QA\d/.test(r[0])).length,65);
});
test('reconciliation department selection changes ERP checks without changing the saved plan',()=>{
  const u=overviewUI([batch()],[transaction({department:'NLC Production WIP GAS'})]);assert.match(u.html(),/outside selected department/);u.p.elements.get('ops-recon-department').onchange({target:{value:''}});assert.match(u.html(),/Completed — ERP confirmed/);assert.deepEqual(u.p.json('fullState()'),u.before);assert.equal(u.p.storage.size,0);
});
test('ERP record drill-down sets exact Job/SKU and permits all history through the cutoff',async()=>{
  const initial={version:1,master:{items:{},issues:[]},stock:[],watch:[],transactions:[transaction({date:'2026-10-30'}),transaction({id:'ID2',job:'OTHER'})],imports:{transactions:source}};const u=await towerUI(initial);u.api.openView('production',{from:'',to:scope.asOf,job:'QA1',sku:'QA_NLC',department:T.CFC});u.view('production');u.api.exportView();const text=await u.downloads[0].text();assert.match(text,/2026-10-30/);assert.doesNotMatch(text,/OTHER/);assert.deepEqual(u.saved(),initial);
});
