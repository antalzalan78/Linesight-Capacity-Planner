const test=require('node:test');
const assert=require('node:assert/strict');
const {planner}=require('./helpers/planner.cjs');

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

test('missing descriptions add no empty label and subsequent SKU edits refresh both tooltips',()=>{
  const p=setup('   ');
  for(const tip of titles(p))assert.doesNotMatch(tip,/Item description:|undefined|null/);
  p.run(`skus=[];renderMPS();`);
  for(const tip of titles(p))assert.doesNotMatch(tip,/Item description:|undefined|null/);
  p.set('skus',[{code:'SKU1',pg:'soda',name:'Updated imported description'}]);
  p.run('renderMPS();');
  for(const tip of titles(p))assert.ok(tip.includes('Item description: Updated imported description'));
});
