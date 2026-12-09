const test=require('node:test');
const assert=require('node:assert/strict');
const {planner}=require('./helpers/planner.cjs');
const {towerUI}=require('./helpers/control-tower.cjs');

function setup(name='Full item description — no truncation'){
  const p=planner();
  p.set('skus',[{code:'SKU1',pg:'soda',name}]);
  p.run(`curDate=new Date(2026,10,1);calEvents={};calSeeded=[2026];
    lineBase=[{name:'Line1',cap:100,pg:'soda',hc:1,hcDay:0}];lineOvr={};syncLines();
    mps=[{date:'2026-11-02',line:'Line1',sku:'SKU1',qty:1260,job:'10001',seq:2,
      produced:250,status:'In process',actualDate:'2026-11-03'},
      {date:'2026-11-02',line:'Line1',sku:'SKU1',qty:5250,job:'10002',unalloc:true}];
    renderMPS();`);
  return p;
}
function titles(p){
  const grid=p.elements.get('mps-grid').body.rows.map(r=>r.innerHTML).join('');
  const tray=p.elements.get('mps-tray-list').innerHTML;
  return [grid.match(/class="mps-chip[^\"]*"[^>]*title="([^\"]*)"/)[1],
    tray.match(/class="mps-tray-chip"[^>]*title="([^\"]*)"/)[1]];
}

test('grid and parked batch tooltips show the full SKU description and retain existing details',()=>{
  const name='Full item description — '+ 'long descriptive text '.repeat(15);
  const p=setup(name),[grid,tray]=titles(p);
  for(const tip of [grid,tray])assert.ok(tip.includes('Item description: '+name.trim()));
  for(const detail of ['SKU1: 1,260 (seq 2)','Job no: 10001','Produced: 250',
    'Status: In process','Actual date: 2026-11-03','Remaining: 1,010'])assert.ok(grid.includes(detail),detail);
  assert.ok(tray.includes('SKU1: 5,250\nJob no: 10002'));
  assert.match(p.elements.get('mps-tray-list').innerHTML,/draggable="true" data-gi="1"/);
});

test('tooltip descriptions are HTML-escaped, not markup or additional attributes',()=>{
  const p=setup('Glass "DUO" & <img src=x onerror="alert(1)">'),tips=titles(p);
  for(const tip of tips){
    assert.ok(tip.includes('Glass &quot;DUO&quot; &amp; &lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
    assert.doesNotMatch(tip,/<img|"alert/);
  }
});

test('missing descriptions are explicit and subsequent SKU edits refresh both tooltips',()=>{
  const p=setup('   ');
  for(const tip of titles(p))assert.match(tip,/^Item description: Not available$/m);
  p.run(`skus=[];renderMPS();`);
  for(const tip of titles(p))assert.match(tip,/^Item description: Not available$/m);
  p.set('skus',[{code:'SKU1',pg:'soda',name:'Updated imported description'}]);
  p.run('renderMPS();');
  for(const tip of titles(p))assert.ok(tip.includes('Item description: Updated imported description'));
});

const erpState=items=>({version:1,master:{items,issues:[]},stock:[],transactions:[],imports:{},watch:[]});
test('old blank SKU names use saved Masterdata in both tooltips without modifying the plan',async()=>{
  const p=setup(''),u=await towerUI(erpState({SKU1:{name:'Master description "Glass" & cap',conflicts:['Type']}}));
  const before=p.json('fullState()'),storage=[...p.storage];
  p.context.window.LineSightTowerUI=u.api;p.run('renderMPS();');
  for(const tip of titles(p))assert.match(tip,/Item description: Master description &quot;Glass&quot; &amp; cap/);
  assert.deepEqual(p.json('fullState()'),before);assert.deepEqual([...p.storage],storage);
});

test('Masterdata description lookup rejects ambiguous names, not unrelated category conflicts',async()=>{
  const initial=erpState({
    '123_NLC':{name:'Unique description',conflicts:['Type']},
    AMBIGUOUS:{name:'Conflicting masterdata',conflicts:['Description']},
    MISSING:{name:'Unclassified',conflicts:[]},BLANK:{name:'  ',conflicts:[]}
  }),u=await towerUI(initial);
  assert.equal(u.api.getItemDescription(' 123 '),'Unique description');
  for(const code of ['AMBIGUOUS','MISSING','BLANK','UNKNOWN'])assert.equal(u.api.getItemDescription(code),'');
  assert.deepEqual(u.saved(),initial);
});

test('ERP load and approved Masterdata changes refresh descriptions; a preview or cancel does not',async()=>{
  let refreshes=0;const u=await towerUI(erpState({SKU1:{name:'Before',conflicts:[]}}),{workOrderBridge:{refreshDescriptions(){refreshes++;}}});
  assert.equal(refreshes,1);
  const file={name:'synthetic-master.csv',matrix:[['Item Code2','Type','Description'],['SKU1','Bottle','After']]};
  await u.api.prepareFolder('master',file,{});assert.equal(refreshes,1);assert.equal(u.api.getItemDescription('SKU1'),'Before');
  u.element('ct-cancel').onclick();assert.equal(refreshes,1);
  await u.api.prepareFolder('master',file,{});await u.element('ct-apply').onclick();
  assert.equal(refreshes,2);assert.equal(u.api.getItemDescription('SKU1'),'After');
});

test('failed Masterdata saves cannot change a tooltip description',async()=>{
  const u=await towerUI(erpState({SKU1:{name:'Before',conflicts:[]}}),{failWrite:true});
  await u.api.prepareFolder('master',{name:'test.csv',matrix:[['Item Code2','Type','Description'],['SKU1','Bottle','Unsaved']]},{});
  await u.element('ct-apply').onclick();assert.equal(u.api.getItemDescription('SKU1'),'Before');
});

test('work-order refresh fills an existing empty SKU name from ERP even without a category mapping',()=>{
  const p=setup('');
  const parsed=p.run(`LineSightWorkOrders.parse([['Work Order','Assembly','Assembly Description','WO Status','UOM','Start','Complet.','Remain.','Planned Start Date','Machine line','Manufacturing Dep'],['10001','SKU1','ERP assembly description','Planned','ea',1260,0,1260,'08-12-2026','CFC-L1','CFC']])`);
  p.context.testReport=parsed;
  const ticket=p.json(`window.LineSightWorkOrderBridge.preview(testReport,{asOf:'2026-12-09'},{})`);
  assert.equal(ticket.nextSkus[0].name,'ERP assembly description');
  assert.equal(p.json('skus[0].name'),'');
});
