(function(){
  'use strict';
  const F=window.LineSightFolderImport,el=id=>document.getElementById(id),esc=window.LineSightProduction.escapeHTML;
  const KEY='ls_folder_import_receipts_v1',VERSION='20261204-1',B=window.LineSightFolderBridge;
  let handle=null,files=[],choices={},outcomes={},excluded=new Set(),completed=new Set(),active=null,scanning=false,scanned=false,accessing=false,routing=false,serial=0,viewSerial=0,evaluated=null,worker=null,abortInspection=null,connected='No folder connected',stockDate='',receipts={},note='';
  const today=()=>new Date().toLocaleDateString('sv-SE');
  try{const saved=JSON.parse(localStorage.getItem(KEY)||'{}');for(const s of F.SOURCES){const r=saved[s.key];if(r&&/^[a-f0-9]{64}$/.test(r.hash)&&/^[a-f0-9]{64}$/.test(r.target))receipts[s.key]=r;}}catch{}
  const pending=()=>!!active||B.pending();
  const message=(text,error=false)=>{el('folder-message').textContent=text;el('folder-message').className='ct-status'+(error?' ct-error':'');};
  async function digest(text){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),v=>v.toString(16).padStart(2,'0')).join('');}
  async function target(kind,date=''){
    const tower=window.LineSightTowerUI;
    if(['master','stock'].includes(kind))return digest(await tower.folderState(kind,date));
    if(kind==='production')return digest(JSON.stringify([await tower.folderState(kind),B.planState(kind)]));
    return digest(JSON.stringify([await tower.folderState('master'),B.planState(kind)]));
  }
  function localDate(value){return value?new Date(value).toLocaleString('en-GB'):'Never through folder refresh';}
  function mount(){
    if(el('folder-connect'))return;
    el('folder-import-panel').innerHTML=`<div class="hub-panel-heading"><div><h2>Refresh from folder</h2><p>Select one report folder, then review changed sources in order. ERP extraction remains manual.</p></div></div>
      <div class="folder-actions"><button class="add-btn" id="folder-connect">Connect report folder</button><button class="add-btn" id="folder-scan">Refresh from folder</button><button class="add-btn" id="folder-disconnect">Disconnect folder</button><button class="add-btn" id="folder-stop-scan" hidden>Cancel scan</button><label class="folder-files-label">Or select report files together<input type="file" id="folder-files" accept=".xlsx,.xlsm,.xls,.csv" multiple aria-label="Select report files together"></label></div>
      <p class="info-text" id="folder-connection"></p><div id="folder-message" role="status" aria-live="polite" class="ct-status"></div>
      <div class="folder-table-scroll" tabindex="0" aria-label="Folder report status"><table class="gt folder-table"><thead><tr><th>Include</th><th>Source</th><th>Detected file</th><th>Status</th><th>Last successful folder import</th></tr></thead><tbody id="folder-rows"></tbody></table></div>
      <div class="folder-actions"><button class="add-btn" id="folder-next">Review changed imports</button><button class="add-btn" id="folder-open-active" hidden>Open current review</button></div>
      <details class="info-text folder-help"><summary>How folder refresh works</summary><p>Read-only access to the selected folder's top level; subfolders and Excel temporary files are ignored. Up to 100 report files / 500 MB per scan, 100 MB per file. Recognition inspects report columns, not names; full validation happens in the existing preview. Choose explicitly when several files match a source. Confirm the stock reporting date; file modification times are not business dates.</p><p>Only successful imports record a content hash and destination signature. Undo, changed planning data or changed Masterdata can require review even for an unchanged file. Failed / cancelled imports are never marked applied. Each source saves separately; this is not an all-files transaction. Earlier applied sources remain saved if a later source fails.</p><p>Folder permission and import receipts stay in this browser, separate from planner cloud sync and ERP backups. Disconnect removes the saved folder link, not report files or planning data; browser settings control permission revocation. No background scan runs while this page is closed. Without folder API support, select files together again on each refresh.</p></details><div id="folder-file-issues"></div>`;
    el('folder-connect').onclick=connect;el('folder-scan').onclick=scanFolder;el('folder-disconnect').onclick=disconnect;
    el('folder-stop-scan').onclick=()=>{if(!scanning)return;serial++;abortInspection?.();scanning=false;scanned=false;files=[];choices={};evaluated=null;render();message('Scan cancelled. No imports were applied.');};
    el('folder-files').onchange=()=>{const chosen=[...el('folder-files').files];el('folder-files').value='';scan(chosen);};
    el('folder-next').onclick=()=>next(false);el('folder-open-active').onclick=()=>{if(active)window.openDataHub(F.SOURCES.find(s=>s.key===active.kind).section);};
  }
  function render(rows=evaluated||F.rows(files,choices,receipts)){
    mount();
    el('folder-connection').textContent=connected+(handle?' · read-only · top-level files only':'')+(typeof window.showDirectoryPicker!=='function'?' · Folder access is unavailable in this browser; use Select report files together.':'');
    const locked=scanning||accessing||routing||!!active;el('folder-stop-scan').hidden=!scanning;
    for(const id of ['folder-connect','folder-files','folder-disconnect'])el(id).disabled=locked;
    el('folder-connect').disabled=locked||typeof window.showDirectoryPicker!=='function';
    el('folder-scan').disabled=locked||!handle;el('folder-disconnect').disabled=locked||!handle;
    el('folder-next').disabled=locked||!files.some(f=>f.kind&&!f.error);el('folder-open-active').hidden=!active;
    const labels={missing:scanning?'Scanning…':scanned?'Not found — existing data kept':'Not scanned yet',choose:'Choose a file',ready:'Ready for validation',new:'New file — review',changed:'Changed file — review',unchanged:'Unchanged — skipped',review:'Awaiting review / Apply',applied:'Applied this refresh',skipped:'Excluded this refresh',date:'Confirm reporting date',error:'Import failed — review again',cancelled:'Review cancelled'};
    el('folder-rows').innerHTML=rows.map((r,i)=>{
      if(excluded.has(r.key))r.state='skipped';if(completed.has(r.key))r.state='applied';if(active?.kind===r.key)r.state='review';
      if(outcomes[r.key]){r.detail=outcomes[r.key].message;if(!active&&!completed.has(r.key)&&!excluded.has(r.key))r.state=outcomes[r.key].status;}
      return `<tr><td><input type="checkbox" id="folder-include-${i}" aria-label="Include ${esc(r.label)}" ${!excluded.has(r.key)?'checked':''} ${!r.candidates.length||locked?'disabled':''}></td><td>${esc(r.label)}</td><td>${r.candidates.length>1?`<select class="si" id="folder-choice-${i}" aria-label="File for ${esc(r.label)}" ${locked?'disabled':''}><option value="">Choose one of ${r.candidates.length} files…</option>${r.candidates.map(c=>`<option value="${esc(c.id)}" ${r.selected?.id===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select>`:esc(r.selected?.name||'—')}${r.key==='stock'&&r.candidates.length?`<label class="folder-date-label">Stock reporting date<input type="date" class="ni" id="folder-stock-date" value="${esc(stockDate)}" max="${today()}" ${locked?'disabled':''}></label>`:''}</td><td><span class="folder-state ${['choose','date'].includes(r.state)?'warn':''}">${esc(labels[r.state])}</span>${r.detail?'<small>'+esc(r.detail)+'</small>':''}</td><td>${r.receipt?esc(localDate(r.receipt.at))+'<small>'+esc(r.receipt.source)+(r.receipt.reportDate?' · '+esc(r.receipt.reportDate):'')+'</small>':'Never through folder refresh'}</td></tr>`;
    }).join('');
    rows.forEach((r,i)=>{
      el('folder-include-'+i).onchange=e=>{e.target.checked?excluded.delete(r.key):excluded.add(r.key);assess();};
      if(r.candidates.length>1)el('folder-choice-'+i).onchange=e=>{choices[r.key]=e.target.value;assess();};
    });
    if(files.some(f=>f.kind==='stock'))el('folder-stock-date').onchange=e=>{stockDate=e.target.value;assess();};
    const issues=files.filter(f=>f.error);el('folder-file-issues').innerHTML=issues.length?`<details class="info-text"><summary>${issues.length} files not prepared</summary>${issues.map(f=>'<p><strong>'+esc(f.name)+'</strong>: '+esc(f.error)+'</p>').join('')}</details>`:'';
  }
  async function assess(){
    const token=serial,view=++viewSerial,rows=F.rows(files,choices,receipts);
    for(const row of rows){
      if(!row.selected)continue;
      row.state=!row.receipt?'new':row.receipt.hash!==row.selected.hash?'changed':'ready';
      if(row.key==='stock'&&(!window.LineSightProduction.validDate(stockDate)||stockDate>today())){row.state='date';continue;}
      try{const sig=await target(row.key,row.key==='stock'?stockDate:'');if(F.same(row.receipt,row.selected,sig,row.key==='stock'?stockDate:''))row.state='unchanged';else if(row.receipt?.hash===row.selected.hash)row.detail='Same file, but destination or reporting date changed; review again.';}
      catch(e){row.detail=e.message;}
    }
    if(token===serial&&view===viewSerial){evaluated=rows;render(rows);}return rows;
  }
  function inspect(file){return new Promise((resolve,reject)=>{
    const current=new Worker('./src/folder-import-worker.js?v='+VERSION);worker=current;
    const timeout=setTimeout(()=>{finish();reject(Error('Report inspection timed out; use a smaller export.'));},60000);
    const finish=()=>{clearTimeout(timeout);current.terminate();if(worker===current){worker=null;abortInspection=null;}};
    abortInspection=()=>{finish();reject(Error('Scan cancelled.'));};
    current.onmessage=e=>{finish();e.data.error?reject(Error(e.data.error)):resolve(e.data.result);};current.onerror=()=>{finish();reject(Error('Report inspection worker could not start.'));};current.postMessage({file});
  });}
  async function scan(chosen){
    if(scanning||accessing||routing||pending()){message('Finish or cancel the existing import preview / pending MPS update first.',true);return;}
    const candidates=chosen.filter(f=>F.supported(f.name));
    if(candidates.length>100||candidates.reduce((n,f)=>n+f.size,0)>500*1024*1024){message('Scan limited to 100 reports / 500 MB. Use a smaller report folder.',true);return;}
    const token=++serial;scanning=true;files=[];choices={};outcomes={};excluded=new Set();completed=new Set();evaluated=null;render();
    try{
      for(const [i,file] of candidates.entries()){
        message(`Inspecting ${i+1} / ${candidates.length}: ${file.name}`);
        try{files.push({id:String(i),name:file.name,file,...await inspect(file)});}catch(e){files.push({id:String(i),name:file.name,file,error:e.message});}
        if(token!==serial)return;
      }
      const stock=files.filter(f=>f.kind==='stock');stockDate=stock.length===1&&receipts.stock?.hash===stock[0].hash?receipts.stock.reportDate||'':'';
      scanned=true;
      message(candidates.length?'Scan complete. Choose any ambiguous files, confirm the stock date, then review changed imports. No data has been applied.':'No supported Excel / CSV reports found. Existing data was kept.');
    }finally{if(token===serial){scanning=false;await assess();}}
  }
  async function result(context,event){
    if(active!==context)return;
    if(event.status==='attention'){outcomes[context.kind]={status:'review',message:event.message};render();message(event.message||'The import needs attention in its existing preview.',true);return;}
    if(event.status!=='applied'){outcomes[context.kind]={status:event.status==='cancelled'?'cancelled':'error',message:event.message||'Not applied; no success receipt recorded.'};active=null;message(event.status==='cancelled'?'Review cancelled. Earlier applied sources remain saved; this source was not marked successful.':event.message||'Import failed; no success receipt recorded.',event.status!=='cancelled');await assess();return;}
    try{
      const date=context.kind==='stock'?event.reportDate||context.reportDate:'',signature=await target(context.kind,date);
      const entry=F.receipt(context.kind,context.file,signature,date);const updated={...receipts,[context.kind]:entry};localStorage.setItem(KEY,JSON.stringify(updated));receipts=updated;note='';
    }catch(e){note='Import saved, but its folder receipt could not be recorded: '+e.message;}
    completed.add(context.kind);delete outcomes[context.kind];active=null;await assess();
    if(note){message(note,true);return;}
    // Let the source importer release its busy flag before preparing the next source.
    setTimeout(()=>next(true),0);
  }
  async function next(automatic){
    if(scanning||accessing||routing||active)return;
    if(B.pending()){message('Finish or cancel the existing import preview / pending MPS update first.',true);return;}
    routing=true;let rows;try{rows=await assess();
    const row=rows.find(r=>!excluded.has(r.key)&&!completed.has(r.key)&&!['missing','unchanged'].includes(r.state));
    if(!row){message(automatic?'Folder review finished. Applied sources are saved; unchanged, excluded and missing sources were not overwritten.':'No changed sources need review. Missing sources do not clear saved data.');return;}
    if(['choose','date'].includes(row.state)){message(row.state==='choose'?'Choose one file for '+row.label+' before continuing.':'Confirm the stock reporting date before continuing.',true);return;}
    const context={kind:row.key,file:row.selected,reportDate:row.key==='stock'?stockDate:'',notify:event=>result(context,event).catch(e=>message(e.message,true))};active=context;render(rows);
    try{
      const verified=await inspect(row.selected.file);if(verified.hash!==row.selected.hash||verified.kind!==row.key)throw Error('The selected file changed after scanning. Refresh the folder and review the new file.');
      delete outcomes[row.key];
      window.openDataHub(row.section);message('Review '+row.label+' below. Use its existing Apply button; nothing is applied automatically.');
      if(row.key==='workorders')B.openWorkOrders(row.selected.file,context);
      else if(row.key==='demand')window.LineSightDemandUI.upload(row.selected.file,context);
      else await window.LineSightTowerUI.prepareFolder(row.key==='production'?'transactions':row.key,row.selected.file,context);
    }catch(e){await result(context,{status:'error',message:e.message});}
    }finally{routing=false;render(rows);}
  }
  async function folderStore(operation,value){
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open('linesight-import-folder',1);request.onupgradeneeded=()=>request.result.createObjectStore('connection');request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{const db=request.result;try{
        const tx=db.transaction('connection',operation==='get'?'readonly':'readwrite'),store=tx.objectStore('connection');
        const job=operation==='get'?store.get('folder'):operation==='delete'?store.delete('folder'):store.put(value,'folder');let output;
        job.onsuccess=()=>{output=job.result;};tx.oncomplete=()=>{db.close();resolve(output);};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error||Error('Folder link could not be stored.'));};
      }catch(e){db.close();reject(e);}};
    });
  }
  async function connect(){
    if(scanning||routing||pending()){message('Finish or cancel the current import first.',true);return;}
    try{
      const picked=await window.showDirectoryPicker({mode:'read',id:'linesight-reports'});handle=picked;connected='Connected folder: '+picked.name;
      try{await folderStore('put',picked);}catch{connected+=' · link remembered for this session only';}
      render();await scanFolder();
    }catch(e){if(e.name!=='AbortError')message('Folder access failed: '+e.message+'. You can select report files together instead.',true);}
  }
  async function scanFolder(){
    if(!handle||scanning||accessing||routing||pending()){if(pending())message('Finish or cancel the current import first.',true);return;}
    accessing=true;render();
    try{
      // Called only by a user action (or the immediately completed picker), never on page load.
      if(await handle.requestPermission({mode:'read'})!=='granted')throw Error('Read permission not granted. Reconnect the folder or select files together.');
      const chosen=[];for await(const entry of handle.values()){if(entry.kind==='file'&&F.supported(entry.name)){if(chosen.length>=100)throw Error('More than 100 report files. Use a smaller folder.');chosen.push(await entry.getFile());}}
      accessing=false;await scan(chosen);
    }catch(e){files=[];choices={};evaluated=null;scanned=false;completed.clear();serial++;message('Folder refresh failed: '+e.message,true);}
    finally{accessing=false;render();}
  }
  async function disconnect(){
    if(scanning||routing||pending()){message('Finish or cancel the current import first.',true);return;}
    try{await folderStore('delete');}catch(e){message('Could not remove the saved folder link: '+e.message,true);return;}
    handle=null;files=[];choices={};completed.clear();evaluated=null;scanned=false;connected='No folder connected';serial++;render();message('Folder disconnected. No report files, planning data or import receipts were deleted.');
  }
  window.LineSightFolderUI={refresh:()=>{mount();render();},scanFiles:scan,isActive:()=>!!active||routing||accessing};mount();render();
  folderStore('get').then(saved=>{if(saved&&!handle){handle=saved;connected='Saved folder: '+saved.name+' · click Refresh to grant / check read access';render();}}).catch(()=>{});
})();
