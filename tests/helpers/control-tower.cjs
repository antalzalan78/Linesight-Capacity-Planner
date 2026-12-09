const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const T=require('../../src/control-tower.js');

// Exercise the actual UI handlers without reading or writing browser/user storage.
async function towerUI(initial,{failWrite=false,openDataHub,productionBridge,workOrderBridge}={}){
  let saved=initial?structuredClone(initial):undefined;
  let writes=0;
  const elements=new Map(),downloads=[],plots=[];
  const tabs=['materials','explorer','production','imports'].map(view=>({dataset:{view},setAttribute(){}}));
  const inputs=['master','stock','transactions'].map(kind=>({dataset:{import:kind},files:[]}));
  function element(id){
    if(elements.has(id))return elements.get(id);
    const value={id,innerHTML:'',textContent:'',value:'',dataset:{},style:{},disabled:false,
      parentElement:{innerHTML:''},children:[],setAttribute(){},appendChild(child){if(child.parentElement?.children)child.parentElement.children=child.parentElement.children.filter(c=>c!==child);this.children.push(child);child.parentElement=this;return child;},remove(){if(this.parentElement?.children)this.parentElement.children=this.parentElement.children.filter(c=>c!==this);},before(){},click(){},
      querySelectorAll:selector=>selector==='[data-view]'?tabs:selector==='[data-import]'?inputs:[]};
    elements.set(id,value);return value;
  }
  const db={transaction(){
    const tx={objectStore:()=>({get:()=>{const req={};queueMicrotask(()=>req.onsuccess?.({}));Object.defineProperty(req,'result',{get:()=>saved});return req;},
      put:next=>queueMicrotask(()=>{writes++;if(typeof failWrite==='function'?failWrite(writes,next):failWrite){tx.error=Error('Storage full');tx.onerror?.();}else{saved=structuredClone(next);tx.oncomplete?.();}})}),
      abort(){tx.onabort?.();}};
    return tx;
  }};
  const window={LineSightTower:T,LineSightOverview:require('../../src/operations-overview.js'),Chart:true};
  if(openDataHub)window.openDataHub=openDataHub;
  if(productionBridge)window.LineSightProductionBridge=productionBridge;
  if(workOrderBridge)window.LineSightWorkOrderBridge=workOrderBridge;
  const context=vm.createContext({console,Date,Math,Map,Set,JSON,Blob,queueMicrotask,
    document:{createElement:()=>element(Symbol()),querySelector:element,getElementById:element},window,
    indexedDB:{open(){const req={result:db};queueMicrotask(()=>req.onsuccess?.());return req;}},
    location:{hash:''},confirm:()=>true,setTimeout(){},switchTab(){},
    URL:{createObjectURL(blob){downloads.push(blob);return 'blob:synthetic';},revokeObjectURL(){}},
    Chart:class{constructor(canvas,config){this.canvas=canvas;this.config=config;plots.push(this);}destroy(){this.destroyed=true;}},
    Worker:class{postMessage({kind,file}){queueMicrotask(()=>{try{this.onmessage({data:{result:T[kind](file.matrix)}});}catch(error){this.onmessage({data:{error:error.message}});}});}terminate(){}}
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','..','src','control-tower-ui.js'),'utf8'),context);
  const flush=()=>new Promise(resolve=>setImmediate(resolve));await flush();
  return {element,tabs,inputs,downloads,plots,flush,api:window.LineSightTowerUI,saved:()=>saved,html:()=>element('ct-body').innerHTML,hubHtml:()=>['datahub-master-controls','datahub-stock-controls','datahub-monitors-controls','datahub-backup-controls','datahub-quality','datahub-erp-imports'].map(id=>element(id).innerHTML).join(''),productionHtml:()=>element('production-import-preview').innerHTML,
    view:kind=>tabs.find(t=>t.dataset.view===kind).onclick(),
    change:(id,value)=>{element(id).value=value;element(id).onchange({target:{value}});}};
}
module.exports={towerUI};
