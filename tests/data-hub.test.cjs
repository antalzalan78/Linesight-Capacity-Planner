const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const T=require('../src/control-tower.js');
const {planner}=require('./helpers/planner.cjs');
const {towerUI}=require('./helpers/control-tower.cjs');
const html=fs.readFileSync(path.join(__dirname,'..','linesight_monthly_planner14.html'),'utf8');
const state=()=>({version:1,revision:1,master:{items:{},issues:[]},stock:[],transactions:[],imports:{},watch:[]});
const stockFile={name:'synthetic-stock.csv',matrix:[['Item','Location','On Hand','Available'],['QA_NLC',T.AVAILABLE[0],30,25]]};

test('Data Hub moves the original planning forms instead of cloning upload inputs or changing plan data',()=>{
  const p=planner(),before=p.json('fullState()'),moved=[],production=[],demand=[];
  p.run("document.getElementById('datahub-planning-imports')");
  p.elements.get('datahub-planning-imports').appendChild=node=>moved.push(node);
  p.run("document.getElementById('datahub-demand-imports')");p.elements.get('datahub-demand-imports').appendChild=node=>demand.push(node);
  p.run("document.getElementById('datahub-production-imports')");p.elements.get('datahub-production-imports').appendChild=node=>production.push(node);
  p.run('mountPlannerImports()');
  assert.equal(moved[0],p.elements.get('mps-import-card'));assert.equal(demand[0],p.elements.get('demand-import-card'));
  assert.equal(production[0],p.elements.get('completion-import-card'));
  assert.equal(moved.length,1);assert.equal(demand.length,1);assert.deepEqual(p.json('fullState()'),before);
  for(const id of ['mps-file','production-report-file','imp-file'])assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
  assert.doesNotMatch(html,/<input[^>]*id="completion-file"/);
  assert.match(html,/data-panel="datahub"/);assert.match(html,/id="panel-datahub"/);
  assert.match(html,/not included in planner cloud sync/);
});

test('opening Data Hub shows current planner counts without inventing import timestamps',()=>{
  const p=planner();let mounts=0;p.context.window.LineSightTowerUI={renderImports(){mounts++;}};
  p.set('pgDemand',{'2026-11':{soda:0,bottle:123}});const before=p.json('fullState()');
  p.run('renderDataHub()');assert.equal(mounts,1);
  assert.match(p.elements.get('datahub-planner-status').textContent,/2 month \/ product-group demand values/);
  assert.match(p.elements.get('datahub-planner-status').textContent,/not an import history/);
  assert.deepEqual(p.json('fullState()'),before);
});

test('the ERP hub exposes numbered-source controls, monitor setup and backup restoration without writes',async()=>{
  const initial=state(),p=await towerUI(initial);p.api.renderImports();
  for(const label of ['Import Masterdata','Import Stock on hand','Import monitor setup','Restore ERP backup','Download ERP backup'])assert.ok(p.hubHtml().includes(label),label);
  for(const id of ['ct-restore','ct-import-monitors'])assert.equal(typeof p.element(id).onchange,'function');
  assert.ok(p.inputs.every(input=>typeof input.onchange==='function'));assert.deepEqual(p.saved(),initial);
  const preview=p.element('ct-import-preview');preview.innerHTML='Unapplied preview';p.api.renderImports();
  assert.equal(preview.innerHTML,'Unapplied preview');
});

test('Control Tower import entry points delegate to Data Hub without replacing source data',async()=>{
  const calls=[],initial=state(),p=await towerUI(initial,{openDataHub:section=>calls.push(section)});
  p.view('imports');p.element('ct-open-imports').onclick();p.element('ct-open-monitor-setup').onclick();
  assert.deepEqual(calls,['erp','erp','settings']);assert.deepEqual(p.saved(),initial);
});

test('stock imports in Data Hub still require Apply and stay in the hub after durable save',async()=>{
  const initial=state(),p=await towerUI(initial);p.api.renderImports();p.element('ct-stock-report-date').value='2026-11-19';
  const input=p.inputs.find(i=>i.dataset.import==='stock');input.files=[stockFile];input.onchange();await p.flush();
  assert.deepEqual(p.saved(),initial);assert.match(p.element('ct-import-preview').innerHTML,/Apply import/);
  await p.element('ct-apply').onclick();
  assert.equal(p.saved().stock[0].date,'2026-11-19');assert.equal(p.saved().stock[0].rows[0].available,25);
  assert.match(p.element('datahub-erp-message').textContent,/Stock snapshot saved/);assert.doesNotMatch(p.element('datahub-erp-message').textContent,/shown below/);
  assert.match(p.hubHtml(),/1 stock snapshots/);assert.deepEqual(p.saved().master,initial.master);assert.deepEqual(p.saved().transactions,initial.transactions);
});

test('a stock replacement cannot bypass explicit correction approval in Data Hub',async()=>{
  const initial=state();initial.stock=[{date:'2026-11-19',rows:[{sku:'QA_NLC',location:T.AVAILABLE[0],available:10,onHand:10}]}];
  const p=await towerUI(initial);p.api.renderImports();p.element('ct-stock-report-date').value='2026-11-19';
  const input=p.inputs.find(i=>i.dataset.import==='stock');input.files=[stockFile];input.onchange();await p.flush();
  assert.match(p.element('ct-import-preview').innerHTML,/id="ct-apply" class="add-btn" disabled/);await p.element('ct-apply').onclick();assert.deepEqual(p.saved(),initial);
  p.element('ct-confirm-change').checked=true;p.element('ct-confirm-change').onchange({target:{checked:true}});
  await p.element('ct-apply').onclick();assert.equal(p.saved().stock.length,1);assert.equal(p.saved().stock[0].rows[0].available,25);
});

test('failed ERP hub writes keep existing data and leave a visible retryable error',async()=>{
  const initial=state(),p=await towerUI(initial,{failWrite:true});p.api.renderImports();p.element('ct-stock-report-date').value='2026-11-19';
  const input=p.inputs.find(i=>i.dataset.import==='stock');input.files=[stockFile];input.onchange();await p.flush();await p.element('ct-apply').onclick();
  assert.deepEqual(p.saved(),initial);assert.match(p.element('datahub-erp-message').textContent,/not saved/);assert.equal(p.element('ct-apply').disabled,false);
});

test('monitor setup uploads in the hub require approval and do not replace source records',async()=>{
  const initial=state(),p=await towerUI(initial);p.api.renderImports();
  const monitors=T.defaultMonitors([{sku:'QA_NLC',category:'Glass bottles',family:'QA family',name:'QA',minimum:100}]);
  await p.element('ct-import-monitors').onchange({target:{files:[{name:'private-setup.json',text:async()=>JSON.stringify({kind:'linesight-monitor-setup',version:1,monitors})}]}});
  assert.deepEqual(p.saved(),initial);assert.match(p.element('ct-monitor-import-preview').innerHTML,/Apply monitor setup/);
  await p.element('ct-monitor-apply-setup').onclick();assert.equal(p.saved().monitors[0].groups[0].safetyStock,100);
  assert.deepEqual(p.saved().stock,initial.stock);assert.deepEqual(p.saved().master,initial.master);assert.deepEqual(p.saved().transactions,initial.transactions);
});

test('Data Hub has one upload panel with seven numbered sources and a matching separate guide',()=>{
  const sources=['master','workorders','production','stock','demand','monitors','backup'];
  const rows=[...html.matchAll(/<li class="hub-upload-row" id="datahub-([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(rows,sources);
  assert.equal((html.match(/class="card hub-upload-panel"/g)||[]).length,1);
  assert.equal((html.match(/class="card hub-guide-panel"/g)||[]).length,1);
  for(const [i,source] of sources.entries()){
    assert.ok(html.includes('id="hub-guide-'+source+'"'));
    assert.ok(html.includes('aria-controls="hub-guide-'+source+'"'));
    assert.ok(html.includes('<span class="hub-step" aria-hidden="true">'+String(i+1).padStart(2,'0')+'</span>'));
  }
});

test('source guides open independently of plan data and keep one matching guide selected',()=>{
  const p=planner(),before=p.json('fullState()');p.run("openDataHubGuide('stock')");
  for(const source of ['master','workorders','production','stock','demand','monitors','backup'])assert.equal(p.elements.get('hub-guide-'+source).open,source==='stock');
  p.run("openDataHubGuide('demand')");assert.equal(p.elements.get('hub-guide-stock').open,false);assert.equal(p.elements.get('hub-guide-demand').open,true);
  p.run("openDataHubGuide('unknown')");assert.deepEqual(p.json('fullState()'),before);
});

test('existing import links target the correct numbered row after consolidation',()=>{
  const p=planner(),scrolled=[];p.context.hubSwitches=[];p.run('switchTab=name=>hubSwitches.push(name)');
  for(const source of ['workorders','master','monitors','demand','production']){p.run("document.getElementById('datahub-"+source+"')");p.elements.get('datahub-'+source).scrollIntoView=()=>scrolled.push(source);}
  p.run("openDataHub('planning');openDataHub('erp');openDataHub('settings');openDataHub('demand');openDataHub('production')");
  assert.deepEqual(scrolled,['workorders','master','monitors','demand','production']);assert.equal(p.context.hubSwitches.length,5);
});

test('master and stock previews move beneath the selected source without saving until Apply',async()=>{
  const initial=state(),p=await towerUI(initial);p.api.renderImports();
  const master=p.inputs.find(i=>i.dataset.import==='master');master.files=[{name:'synthetic-master.csv',matrix:[['Item Code2','Type'],['QA_NLC','Bottles']]}];master.onchange();await p.flush();
  assert.equal(p.element('ct-import-preview').parentElement.id,'datahub-master-review');assert.deepEqual(p.saved(),initial);
  p.element('ct-stock-report-date').value='2026-12-02';const stock=p.inputs.find(i=>i.dataset.import==='stock');stock.files=[stockFile];stock.onchange();await p.flush();
  assert.equal(p.element('ct-import-preview').parentElement.id,'datahub-stock-review');assert.deepEqual(p.saved(),initial);
});

test('ERP source rerenders do not replace mounted planning or production previews',async()=>{
  const p=await towerUI(state());p.api.renderImports();
  const mps=p.element('mps-preview'),demand=p.element('imp-preview'),production=p.element('production-import-preview');
  mps.innerHTML='Pending work orders';demand.innerHTML='Pending demand';production.innerHTML='Pending production';
  const stock=p.inputs.find(i=>i.dataset.import==='stock');p.element('ct-stock-report-date').value='2026-12-02';stock.files=[stockFile];stock.onchange();await p.flush();
  // Selecting a non-production ERP source may clear the old production preview by the existing import policy.
  production.innerHTML='Pending production';await p.element('ct-apply').onclick();
  assert.equal(mps.innerHTML,'Pending work orders');assert.equal(demand.innerHTML,'Pending demand');assert.equal(production.innerHTML,'Pending production');
});

test('invalid ERP files show their error beneath the selected source without saving',async()=>{
  const initial=state(),p=await towerUI(initial);p.api.renderImports();p.element('ct-stock-report-date').value='2026-12-02';
  const stock=p.inputs.find(i=>i.dataset.import==='stock');stock.files=[{name:'invalid-synthetic.csv',matrix:[['Item','Location','On Hand'],['QA_NLC','NLC 3PL',30]]}];stock.onchange();await p.flush();
  assert.equal(p.element('ct-import-preview').parentElement.id,'datahub-stock-review');assert.match(p.element('ct-import-preview').innerHTML,/ct-error/);assert.match(p.element('ct-import-preview').innerHTML,/Available/);assert.deepEqual(p.saved(),initial);
});

test('the consolidated hub styles all file inputs consistently and stacks its panels on narrow screens',()=>{
  const css=fs.readFileSync(path.join(__dirname,'..','src','planner-theme.css'),'utf8');
  assert.match(css,/#panel-datahub input\[type=file\]::file-selector-button/);
  assert.match(css,/@media\(max-width:900px\)\{\.hub-workspace\{grid-template-columns:minmax\(0,1fr\)/);
  assert.match(css,/\.hub-help-btn:focus-visible/);assert.match(css,/\.hub-guide-entry>summary:focus-visible/);
});
