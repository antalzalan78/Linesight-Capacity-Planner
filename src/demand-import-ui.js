(function(){
  'use strict';
  const D=window.LineSightDemandImport,B=window.LineSightDemandBridge,el=id=>document.getElementById(id);
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=v=>Number(v).toLocaleString('en-GB');
  let pending=null,serial=0,worker=null,busy=false;
  const folderResult=(p,status,extra={})=>{try{p?.folder?.notify?.({status,...extra});}catch(e){console.warn('Folder import status could not be updated.',e);}};
  function message(text,error=false){el('demand-import-message').textContent=text;el('demand-import-message').className='ct-status'+(error?' ct-error':'');}
  const reference=async fresh=>window.LineSightTowerUI?.getDemandReference?window.LineSightTowerUI.getDemandReference({fresh}):{status:'unavailable'};
  const signature=ref=>JSON.stringify({master:ref.master,source:ref.source});
  function status(){
    const info=B.info();el('demand-source-status').textContent=info?'Last demand snapshot: '+info.source+' / '+info.sheet+' · '+info.months.join(', ')+' · '+fmt(info.included)+' imported, '+fmt(info.excluded)+' excluded units. Imported values can be edited on Product Groups.':'No SKU demand snapshot imported yet. Existing manually entered demand is unchanged until Apply.';
  }
  function cancel(){serial++;worker?.terminate();worker=null;const old=pending;pending=null;folderResult(old,'cancelled');el('imp-preview').innerHTML='';busy=false;el('imp-file').disabled=false;message('Demand import cancelled. No plan data changed.');}
  async function preview(p,ref){
    const sequence=++serial;
    p.ticket=null;
    try{
      ref=ref||await reference(false);if(pending!==p||sequence!==serial)return;
      p.ref=ref;const report=p.book.candidates[p.sheet].report;
      const result=D.aggregate(report,ref.master||{},p.mapping);p.result=result;
      if(ref.status!=='ready')result.errors.unshift(ref.status==='loading'?'Masterdata is still loading. Review again shortly.':'ERP browser storage is unavailable. Load Masterdata before importing demand.');
      const info={kind:'sku-demand',source:p.source,sheet:p.book.candidates[p.sheet].name,at:new Date().toISOString(),format:report.format,months:report.months,total:result.included+result.excluded,included:result.included,excluded:result.excluded,excludedSkus:result.issues.length,masterSource:ref.source?.source||null,masterAt:ref.source?.at||null,mapping:Object.fromEntries(result.categories.filter(c=>c.group!==null&&c.group!==undefined).map(c=>[c.key,c.group]))};
      p.ticket=result.errors.length?null:B.preview(result,{useSource:p.useSource,info});
      const options=group=>'<option value="?" '+(group===null||group===undefined?'selected':'')+'>Choose…</option>'+B.groups.map(g=>'<option value="'+g.key+'" '+(g.key===group?'selected':'')+'>'+esc(g.label)+'</option>').join('')+'<option value="" '+(group===''?'selected':'')+'>Exclude from capacity plan</option>';
      el('imp-preview').innerHTML=`<h3>Review SKU demand</h3><div class="demand-controls"><label>Worksheet<select id="demand-sheet" class="si">${p.book.candidates.map((c,i)=>`<option value="${i}" ${p.sheet===i?'selected':''}>${esc(c.name)} (${c.report.format==='pivot'?'monthly summary':'detailed open quantity'})</option>`).join('')}</select></label><button id="demand-review" class="add-btn">Review again</button><button id="demand-master" class="add-btn">Open Masterdata imports</button></div>
      <p class="info-text">${esc(p.source)} · ${fmt(report.sourceRows)} source rows · ${fmt(result.skuCount)} SKUs. One worksheet only. Masterdata: ${esc(ref.source?.source||'not imported')}.</p>
      <p class="info-text">Full monthly replacement for the months below, including zero values in every planner group. Other months, MPS batches, backlog inputs and ERP records are unchanged.</p>
      ${report.warnings.length?`<p class="ct-status ct-warning">${report.warnings.map(esc).join('<br>')}</p>`:''}
      <div class="demand-table-scroll"><table class="gt"><thead><tr><th>Masterdata Type</th><th>SKUs</th><th>Open quantity</th><th>Planner product group</th></tr></thead><tbody>${result.categories.map((c,i)=>`<tr><td>${esc(c.label)}</td><td>${fmt(c.skus)}</td><td>${fmt(c.qty)}</td><td><select class="si" id="demand-map-${i}" aria-label="Planner group for ${esc(c.label)}">${options(c.group)}</select></td></tr>`).join('')}</tbody></table></div>
      <div class="demand-table-scroll"><table class="gt"><thead><tr><th>Month</th>${B.groups.map(g=>`<th>${esc(g.label)}</th>`).join('')}<th>Imported</th><th>Excluded</th><th>Source total</th></tr></thead><tbody>${report.months.map(m=>`<tr><td>${m}</td>${B.groups.map(g=>`<td>${fmt(result.totals[m][g.key])}</td>`).join('')}<td>${fmt(result.months[m].included)}</td><td>${fmt(result.months[m].excluded)}</td><td>${fmt(result.months[m].total)}</td></tr>`).join('')}</tbody></table></div>
      ${result.issues.length?`<details class="ct-details"><summary>${result.issues.length} excluded SKUs · ${fmt(result.excluded)} units — review reasons</summary><button id="demand-export-issues" class="add-btn">Export all exclusions CSV</button><div class="demand-table-scroll"><table class="gt"><thead><tr><th>SKU</th><th>Description</th><th>Reason</th><th>Quantity</th></tr></thead><tbody>${result.issues.slice(0,100).map(r=>`<tr><td>${esc(r.sku)}</td><td>${esc(r.description)}</td><td>${esc(r.reason)}</td><td>${fmt(r.qty)}</td></tr>`).join('')}</tbody></table></div>${result.issues.length>100?'<p class="info-text">First 100 shown. CSV includes all exclusions.</p>':''}</details><label class="demand-check"><input type="checkbox" id="demand-approve-excluded"> I accept excluding these ${result.issues.length} SKUs (${fmt(result.excluded)} units) from the capacity plan. Missing items can instead be added to Masterdata, then reviewed again.</label>`:''}
      <label class="demand-check"><input type="checkbox" id="demand-use-source" ${p.useSource?'checked':''}> Use Product group demand for these imported months (month-specific source overrides). Other months keep their current source.</label>
      ${p.ticket?.replaces?'<label class="demand-check"><input type="checkbox" id="demand-approve-replace"> I approve replacing existing monthly demand, including old values becoming zero.</label>':''}
      ${result.errors.length?`<div class="ct-status ct-error">${result.errors.slice(0,15).map(esc).join('<br>')}${result.errors.length>15?'<br>'+result.errors.length+' errors in total':''}</div>`:''}
      <div class="ct-actions"><button class="add-btn" id="demand-apply" ${!p.ticket||result.issues.length||p.ticket.replaces?'disabled':''}>Apply demand snapshot</button><button class="add-btn" id="demand-cancel">Cancel</button></div>`;
      el('demand-sheet').onchange=e=>{p.sheet=Number(e.target.value);preview(p);};
      el('demand-review').onclick=async()=>{try{await preview(p,await reference(true));message('Demand preview refreshed. Review the current values before applying.');}catch(e){message(e.message,true);}};
      el('demand-master').onclick=()=>window.openDataHub('erp');
      result.categories.forEach((c,i)=>el('demand-map-'+i).onchange=e=>{if(e.target.value==='?')delete p.mapping[c.key];else p.mapping[c.key]=e.target.value;preview(p);});
      if(result.issues.length)el('demand-export-issues').onclick=()=>B.exportIssues(result.issues);
      const approved=()=>({approveExcluded:!result.issues.length||!!el('demand-approve-excluded')?.checked,approveReplace:!p.ticket?.replaces||!!el('demand-approve-replace')?.checked});
      const update=()=>{const a=approved();el('demand-apply').disabled=!p.ticket||!a.approveExcluded||!a.approveReplace;};
      if(result.issues.length){el('demand-approve-excluded').checked=false;el('demand-approve-excluded').onchange=update;}
      if(p.ticket?.replaces){el('demand-approve-replace').checked=false;el('demand-approve-replace').onchange=update;}
      el('demand-use-source').onchange=e=>{p.useSource=e.target.checked;preview(p);};
      el('demand-cancel').onclick=cancel;
      const ticket=p.ticket,refSignature=signature(ref);
      el('demand-apply').onclick=async()=>{
        if(pending!==p||p.ticket!==ticket||!ticket||busy)return;const a=approved();if(!a.approveExcluded||!a.approveReplace)return;
        busy=true;el('demand-apply').disabled=true;el('imp-file').disabled=true;
        try{
          const current=await reference(true);if(pending!==p||p.ticket!==ticket)return;
          if(current.status!=='ready'||signature(current)!==refSignature){await preview(p,current);message('Masterdata changed after preview. Review the refreshed classifications and approve again.',true);return;}
          B.commit(ticket,a);pending=null;el('imp-preview').innerHTML='';status();message('Demand snapshot saved: '+report.months.length+' months, '+fmt(result.included)+' imported units, '+fmt(result.excluded)+' explicitly excluded units.');folderResult(p,'applied');
        }catch(e){message('Demand was not saved: '+e.message,true);if(pending===p)el('demand-apply').disabled=false;}
        finally{busy=false;el('imp-file').disabled=false;}
      };
    }catch(e){if(pending===p)message('Could not prepare demand: '+e.message,true);}
  }
  function upload(file,folder=null){
    if(!folder&&window.LineSightFolderUI?.isActive?.()){message('Finish or cancel the current folder review first.',true);return;}
    if(!file||busy)return;serial++;worker?.terminate();pending=null;el('imp-preview').innerHTML='';message('Reading '+file.name+'…');
    const token=serial;const current=new Worker('./src/demand-import-worker.js?v=20261127-1');worker=current;
    current.onmessage=e=>{
      current.terminate();if(token!==serial)return;worker=null;
      if(e.data.error){folderResult({folder},'error',{message:e.data.error});message(e.data.error,true);return;}
      pending={book:e.data.result,sheet:0,source:file.name,mapping:{...B.info()?.mapping},useSource:true,folder};
      preview(pending);message('Review the selected worksheet, Masterdata mapping and monthly totals.');
    };
    current.onerror=()=>{current.terminate();if(token===serial){worker=null;folderResult({folder},'error',{message:'Demand reader could not start.'});message('Demand reader could not start. Refresh the app and try again.',true);}};
    current.postMessage({file});
  }
  function refresh(){const input=el('imp-file');input.onchange=()=>{const file=input.files[0];input.value='';upload(file);};status();}
  window.LineSightDemandUI={refresh,upload,importPending:()=>busy||!!pending||!!worker};refresh();
})();
