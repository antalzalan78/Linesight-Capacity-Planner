const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');const {webcrypto,createHash}=require('node:crypto');
const F=require('../src/folder-import.js');const P=require('../src/production.js');const {towerUI}=require('./helpers/control-tower.cjs');
const {planner}=require('./helpers/planner.cjs');
const matrices={master:[['Item Code2','Type'],['QA_NLC','Bottles']],workorders:[['Work Order','Assembly','WO Status','UOM','Start','Complet.','Remain.','Planned Start Date','Machine line','Manufacturing Dep'],['QA-WO','QA_NLC','Planned','ea',100,0,100,'04-12-2026','CFC-L2','CFC']],production:[['Internal ID','Transaction Date','Item','Quantity','Type'],['QA-ID','04/12/2026','QA_NLC',25,'Work Order Completion']],stock:[['Item','Location','On Hand','Available'],['QA_NLC','NLC 3PL',30,25]],demand:[['Item Code','2026-12'],['QA_NLC',1000]]};
const file=(kind,name=kind+'.csv')=>({name,size:100,matrix:matrices[kind],kind});
const detection=matrix=>F.detect([{name:'Sheet1',matrix}]);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
test('all five standard sources are recognised by columns, independent of names, leading blank rows and header case',()=>{
  for(const [kind,matrix] of Object.entries(matrices))assert.equal(detection([[],matrix[0].map(v=>v.toUpperCase()),...matrix.slice(1)]).kind,kind);
  assert.equal(detection([['Item Code','Scheduled Ship Date Bucket','Open Quantity'],['QA','2026-12',100]]).kind,'demand');
  assert.equal(detection([['Item Code',46357],['QA',100]]).kind,'demand');
  assert.equal(detection([['Item Code',new Date(2026,11,1)],['QA',100]]).kind,'demand');
});
test('mixed workbooks, non-first ERP sheets and unknown schemas never get an automatic route',()=>{
  assert.equal(F.detect([{matrix:matrices.master},{matrix:matrices.stock}]).kind,null);
  assert.match(F.detect([{matrix:[['Cover']]},{matrix:matrices.stock}]).error,/first worksheet/);
  assert.equal(F.detect([{matrix:[['Cover']]},{matrix:matrices.demand}]).kind,'demand');assert.equal(detection([['Job','Qty']]).kind,null);
});
test('temporary, backup and unrelated files are ignored; supported reports retain all source candidates',()=>{
  for(const name of ['~$Master.xlsx','backup.json','image.png'])assert.equal(F.supported(name),false);
  for(const name of ['Demand.XLSX','stock.xls','orders.xlsm','p.csv'])assert.equal(F.supported(name),true);
  const rows=F.rows([{id:'a',kind:'master'},{id:'b',kind:'master'}]);assert.equal(rows[0].state,'choose');assert.equal(rows[0].selected,null);
  assert.equal(F.rows([{id:'a',kind:'master'},{id:'b',kind:'master'}],{master:'b'})[0].selected.id,'b');assert.equal(rows[1].state,'missing');
});
test('success receipts require a content hash, matching destination and confirmed reporting context',()=>{
  const f={name:'a.csv',hash:hash('a')},r=F.receipt('stock',f,hash('target'),'2026-12-04');
  assert.equal(F.same(r,{...f,name:'renamed.csv'},r.target,'2026-12-04'),true);
  for(const [next,target,date] of [[{...f,hash:hash('b')},r.target,r.reportDate],[f,hash('undo'),r.reportDate],[f,r.target,'2026-12-05']])assert.equal(F.same(r,next,target,date),false);
  assert.throws(()=>F.receipt('stock',f,''));assert.throws(()=>F.receipt('backup',f,'target'));
});
async function fixture({savedHandle=null,storage=new Map(),storageFailure=false}={}){
  const elements=new Map(),timers=[],calls=[],permissions=[],targets={master:'m0',stock:'s0',production:'p0',workorders:'w0',demand:'d0'};let nativeHandle=savedHandle,current=null,pending=false;
  function element(id){if(elements.has(id))return elements.get(id);const e={id,value:'',checked:false,disabled:false,hidden:false,textContent:'',className:'',files:[]};let html='';Object.defineProperty(e,'innerHTML',{get:()=>html,set:value=>{html=value;for(const m of value.matchAll(/id="([^"]+)"/g))element(m[1]);}});elements.set(id,e);return e;}
  element('folder-import-panel');const context=vm.createContext({console,Date,JSON,Map,Set,Uint8Array,TextEncoder,crypto:webcrypto,
    document:{getElementById:id=>elements.get(id)||null},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>{if(storageFailure)throw Error('quota');storage.set(k,v);}},
    setTimeout(fn,ms){if(ms===0)timers.push(fn);return 1;},clearTimeout(){},
    indexedDB:{open(){const req={};queueMicrotask(()=>{req.result={close(){},transaction(){const tx={objectStore(){return {get(){const r={};queueMicrotask(()=>{r.result=nativeHandle;r.onsuccess?.();tx.oncomplete?.();});return r;},put(value){const r={};queueMicrotask(()=>{nativeHandle=value;r.onsuccess?.();tx.oncomplete?.();});return r;},delete(){const r={};queueMicrotask(()=>{nativeHandle=null;r.onsuccess?.();tx.oncomplete?.();});return r;}};}};return tx;}};req.onsuccess?.();});return req;}},
    Worker:class{postMessage({file}){if(file.hang)return;queueMicrotask(()=>this.onmessage({data:file.fail?{error:'bad workbook'}:{result:{...detection(file.matrix),hash:hash(file.matrix)}}}));}terminate(){}}
  });
  function open(kind,f,ctx){calls.push({kind,file:f,ctx});current=ctx;pending=true;}
  const window={LineSightFolderImport:F,LineSightProduction:P,openDataHub(){},
    LineSightFolderBridge:{pending:()=>pending,planState:kind=>targets[kind],openWorkOrders:(f,c)=>open('workorders',f,c)},
    LineSightTowerUI:{folderState:async kind=>targets[kind],prepareFolder:async(kind,f,c)=>open(kind==='transactions'?'production':kind,f,c)},LineSightDemandUI:{upload:(f,c)=>open('demand',f,c)}};
  context.window=window;vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/folder-import-ui.js'),'utf8'),context);
  const flush=async()=>{for(let i=0;i<15;i++)await new Promise(r=>setImmediate(r));};await flush();
  return {api:window.LineSightFolderUI,element,window,calls,storage,targets,permissions,flush,
    async next(){await element('folder-next').onclick();await flush();},
    async finish(status='applied',extra={}){if(status!=='attention')pending=false;if(status==='applied')targets[current.kind]+='1';await current.notify({status,...extra});await flush();},
    async advance(){while(timers.length){await timers.shift()();await flush();}},
    handle(value){window.showDirectoryPicker=async options=>{permissions.push(options);return value;};},stored:()=>nativeHandle};
}
test('scan is read-only and missing sources preserve existing data; a review is not a success receipt',async()=>{
  const p=await fixture();await p.api.scanFiles([file('master','anything.csv')]);assert.equal(p.calls.length,0);assert.equal(p.storage.size,0);
  assert.match(p.element('folder-rows').innerHTML,/Not found — existing data kept/);await p.next();assert.equal(p.calls[0].kind,'master');assert.equal(p.storage.size,0);
  await p.finish('cancelled');assert.equal(p.storage.size,0);assert.match(p.element('folder-message').textContent,/cancelled/);
});
test('successful imports advance in dependency order, but never Apply data themselves',async()=>{
  const p=await fixture();await p.api.scanFiles(['demand','stock','production','workorders','master'].map(k=>file(k)));await p.next();assert.equal(p.calls[0].kind,'master');
  await p.finish();assert.equal(p.calls.length,1);await p.advance();assert.equal(p.calls[1].kind,'workorders');
  await p.finish();await p.advance();assert.equal(p.calls[2].kind,'production');await p.finish();await p.advance();
  assert.match(p.element('folder-message').textContent,/stock reporting date/);assert.equal(p.calls.length,3);
  p.element('folder-stock-date').onchange({target:{value:'2026-12-04'}});await p.flush();await p.next();assert.equal(p.calls[3].kind,'stock');
  await p.finish('applied',{reportDate:'2026-12-04'});await p.advance();assert.equal(p.calls[4].kind,'demand');await p.finish();await p.advance();assert.match(p.element('folder-message').textContent,/finished/);
});
test('unchanged successful files are skipped, but Undo or a changed Masterdata dependency requires review',async()=>{
  const p=await fixture();await p.api.scanFiles([file('workorders')]);await p.next();await p.finish();await p.advance();
  await p.api.scanFiles([file('workorders','renamed.csv')]);assert.match(p.element('folder-rows').innerHTML,/Unchanged — skipped/);await p.next();assert.equal(p.calls.length,1);
  p.targets.master='different-master';await p.api.scanFiles([file('workorders')]);assert.match(p.element('folder-rows').innerHTML,/destination or reporting date changed/);await p.next();assert.equal(p.calls.length,2);
});
test('multiple candidates block the queue until an explicit choice or exclusion',async()=>{
  const p=await fixture();await p.api.scanFiles([file('master','one.csv'),file('master','two.csv'),file('workorders')]);await p.next();assert.equal(p.calls.length,0);
  p.element('folder-choice-0').onchange({target:{value:'1'}});await p.flush();await p.next();assert.equal(p.calls[0].file.name,'two.csv');
});
test('failed imports and pending MPS updates never create successful receipts or advance the queue',async()=>{
  const p=await fixture();await p.api.scanFiles([file('master'),file('workorders')]);await p.next();await p.finish('attention',{message:'ERP saved / MPS pending'});await p.advance();assert.equal(p.calls.length,1);assert.equal(p.storage.size,0);assert.equal(p.api.isActive(),true);
  await p.finish('error',{message:'not applied'});assert.equal(p.storage.size,0);assert.equal(p.api.isActive(),false);
});
test('a saved import with a failed receipt write is reported honestly and does not auto-advance',async()=>{
  const p=await fixture({storageFailure:true});await p.api.scanFiles([file('master'),file('workorders')]);await p.next();await p.finish();await p.advance();assert.equal(p.calls.length,1);assert.match(p.element('folder-message').textContent,/Import saved, but/);
});
test('existing manual previews cannot be overwritten by a scan and concurrent starts open only one review',async()=>{
  const p=await fixture();await p.api.scanFiles([file('master')]);await Promise.all([p.next(),p.next()]);assert.equal(p.calls.length,1);await p.api.scanFiles([file('stock')]);assert.match(p.element('folder-message').textContent,/existing import preview/);
});
test('scans reject excessive size/count, expose broken workbooks and never trust a report filename',async()=>{
  const p=await fixture();await p.api.scanFiles(Array.from({length:101},()=>file('master')));assert.match(p.element('folder-message').textContent,/100 reports/);
  await p.api.scanFiles([{...file('master'),size:501*1024*1024}]);assert.match(p.element('folder-message').textContent,/500 MB/);
  await p.api.scanFiles([{...file('master','<img>.csv'),fail:true}]);assert.match(p.element('folder-file-issues').innerHTML,/&lt;img/);assert.doesNotMatch(p.element('folder-file-issues').innerHTML,/<img>/);assert.equal(p.calls.length,0);
});
test('a file changed after scan is not handed to an importer under the old hash',async()=>{
  const p=await fixture(),f=file('master');await p.api.scanFiles([f]);f.matrix=[['unknown']];await p.next();assert.equal(p.calls.length,0);assert.match(p.element('folder-message').textContent,/changed after scanning/);assert.equal(p.storage.size,0);
});
test('saved folder permission is never requested on page load; refresh reads top-level files only',async()=>{
  let requests=0,nested=0;const h={name:'Synthetic',requestPermission:async opts=>{assert.equal(opts.mode,'read');requests++;return 'granted';},async *values(){yield {kind:'directory',name:'private',getFile(){nested++;}};yield {kind:'file',name:'report.csv',getFile:async()=>file('master')};}};
  const p=await fixture({savedHandle:h});assert.equal(requests,0);await p.element('folder-scan').onclick();assert.equal(requests,1);assert.equal(nested,0);assert.equal(p.calls.length,0);
});
test('folder connection is read-only, denial keeps data untouched, and disconnect only forgets the link',async()=>{
  const p=await fixture();let allowed=false;const h={name:'Synthetic',requestPermission:async()=>allowed?'granted':'denied',async *values(){}};p.handle(h);
  await p.element('folder-connect').onclick();assert.equal(p.permissions[0].mode,'read');assert.match(p.element('folder-message').textContent,/not granted/);assert.equal(p.storage.size,0);
  await p.element('folder-disconnect').onclick();assert.equal(p.stored(),null);assert.match(p.element('folder-message').textContent,/No report files/);
});
test('ERP folder adapter uses the original preview and notifies success only after durable Apply',async()=>{
  const initial={version:1,master:{items:{},issues:[]},stock:[],transactions:[],imports:{},watch:[]},p=await towerUI(initial),events=[];p.api.renderImports();
  await p.api.prepareFolder('master',file('master'),{notify:e=>events.push(e)});assert.equal(events.length,0);assert.deepEqual(p.saved(),initial);
  await p.element('ct-apply').onclick();assert.equal(events[0].status,'applied');assert.equal(Object.keys(p.saved().master.items).length,1);assert.ok(await p.api.folderState('master'));
});
test('stock context is explicit and failed durable ERP writes cannot signal success',async()=>{
  const p=await towerUI({version:1,master:{items:{},issues:[]},stock:[],transactions:[],imports:{},watch:[]},{failWrite:true}),events=[];p.api.renderImports();
  await assert.rejects(async()=>p.api.prepareFolder('stock',file('stock'),{reportDate:''}));
  await p.api.prepareFolder('stock',file('stock'),{reportDate:'2026-12-04',notify:e=>events.push(e)});await p.element('ct-apply').onclick();assert.equal(events[0].status,'attention');assert.equal(p.saved().stock.length,0);
});
test('folder assets are local, cache-aligned and preserve a separate read-only responsive panel',()=>{
  const root=path.join(__dirname,'..'),html=fs.readFileSync(path.join(root,'linesight_monthly_planner14.html'),'utf8');for(const asset of ['folder-import.js','folder-import-ui.js'])assert.ok(html.includes(asset+'?v=20261204-1'));
  assert.match(html,/id="folder-import-panel"/);const ui=fs.readFileSync(path.join(root,'src/folder-import-ui.js'),'utf8');assert.doesNotMatch(ui,/fetch\(/);assert.match(ui,/mode:'read'/);assert.doesNotMatch(ui,/createWritable/);
});
test('cancelling an in-flight scan terminates recognition without import receipts or partial routes',async()=>{
  const p=await fixture(),scanning=p.api.scanFiles([{...file('master'),hang:true}]);p.element('folder-stop-scan').onclick();await scanning;
  assert.equal(p.calls.length,0);assert.equal(p.storage.size,0);assert.match(p.element('folder-message').textContent,/Scan cancelled/);
});
test('real local Excel reader and SHA worker recognise each source without importing its data',async()=>{
  const XLSX=require('../vendor/xlsx.full.min.js'),root=path.join(__dirname,'..','src');
  for(const [kind,matrix] of Object.entries(matrices)){
    const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(matrix),'Sheet1');const bytes=XLSX.write(book,{type:'buffer',bookType:'xlsx'}),messages=[];
    const scope={console,Uint8Array,ArrayBuffer,DataView,TextEncoder,TextDecoder,crypto:webcrypto,postMessage:v=>messages.push(v)};scope.self=scope;const context=vm.createContext(scope);
    scope.importScripts=(...names)=>names.forEach(name=>vm.runInContext(fs.readFileSync(path.resolve(root,name.split('?')[0]),'utf8'),context));
    vm.runInContext(fs.readFileSync(path.join(root,'folder-import-worker.js'),'utf8'),context);
    await context.onmessage({data:{file:{size:bytes.length,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}}});
    assert.equal(messages[0].result.kind,kind);assert.equal(messages[0].result.hash,createHash('sha256').update(bytes).digest('hex'));
    await context.onmessage({data:{file:{size:101*1024*1024}}});assert.match(messages[1].error,/100 MB/);
  }
});
test('work-order context reports success only after approved durable save, and cancellation is not a success',async()=>{
  const p=planner(),events=[];p.run('render=()=>{};schedulePush=()=>{};');p.context.window.LineSightWorkOrders=p.context.LineSightWorkOrders;p.context.window.LineSightProduction=p.context.LineSightProduction;
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/work-orders-ui.js'),'utf8'),p.context);const view=p.context.window.LineSightWorkOrderUI;
  await view.preview(matrices.workorders,'synthetic.csv',{notify:e=>events.push(e)});assert.equal(events.length,0);await p.elements.get('wo-apply').onclick();assert.equal(events.length,0);
  p.elements.get('wo-approve').checked=true;await p.elements.get('wo-apply').onclick();assert.equal(events[0].status,'applied');assert.equal(p.json('mps.length'),1);
  await view.preview(matrices.workorders,'synthetic.csv',{notify:e=>events.push(e)});view.cancel();assert.equal(events[1].status,'cancelled');
});
test('demand context uses fresh Masterdata and signals a folder receipt only after Apply',async()=>{
  const p=planner(),events=[];p.run('render=()=>{};schedulePush=()=>{};');p.context.window.LineSightDemandImport=p.context.LineSightDemandImport;
  p.context.window.LineSightTowerUI={getDemandReference:async()=>({status:'ready',master:{QA_NLC:{group:'Soda maker',conflicts:[]}},source:{source:'master.csv'}})};
  p.context.Worker=class{postMessage(){queueMicrotask(()=>this.onmessage({data:{result:require('../src/demand-import.js').discover([{name:'Sheet1',matrix:matrices.demand}])}}));}terminate(){}};
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/demand-import-ui.js'),'utf8'),p.context);
  p.context.window.LineSightDemandUI.upload(file('demand'),{notify:e=>events.push(e)});await new Promise(r=>setImmediate(r));assert.equal(events.length,0);
  await p.elements.get('demand-apply').onclick();assert.equal(events[0].status,'applied');assert.equal(p.json("pgDemand['2026-11'].soda"),1000);
});
test('partial shared production save releases the folder context without falsely recording full success',async()=>{
  const p=planner(),events=[];p.run('render=()=>{};schedulePush=()=>{};');let fail=true;const original=p.context.window.LineSightProductionBridge.commit;
  p.context.window.LineSightProductionBridge.commit=(...args)=>{if(fail)throw Error('quota');return original(...args);};
  const t=await towerUI({version:1,master:{items:{},issues:[]},stock:[],transactions:[],imports:{},watch:[]},{productionBridge:p.context.window.LineSightProductionBridge});t.api.renderImports();
  const report={...file('production'),matrix:[...matrices.production.slice(0,1).map(r=>[...r,'Job','Department']),[...matrices.production[1],'QA-WO','NLC Production WIP CFC']]};
  await t.api.prepareFolder('transactions',report,{notify:e=>events.push(e)});await t.element('ct-apply').onclick();assert.equal(t.saved().productionBridge.pending,true);assert.equal(events[0].status,'error');assert.equal(events.some(e=>e.status==='applied'),false);
  fail=false;t.element('production-review-pending').onclick();await t.element('ct-apply').onclick();assert.equal(t.saved().productionBridge.pending,false);
});
