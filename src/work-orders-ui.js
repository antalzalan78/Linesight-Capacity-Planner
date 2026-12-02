(function(){
  'use strict';
  const W=window.LineSightWorkOrders,B=window.LineSightWorkOrderBridge,el=id=>document.getElementById(id);
  const esc=window.LineSightProduction.escapeHTML,fmt=v=>v===null||v===undefined?'—':Number(v).toLocaleString('en-GB');
  const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
  const reference=async fresh=>window.LineSightTowerUI?.getDemandReference?window.LineSightTowerUI.getDemandReference({fresh}):{status:'unavailable',master:{}};
  const signature=ref=>JSON.stringify({master:ref.master,source:ref.source,status:ref.status});
  let serial=0,pending=null,busy=false,statusFilter='',search='',page=0,lastForecast=null,visible=[];
  function message(value,error=false){el('work-order-message').textContent=value;el('work-order-message').className='ct-status'+(error?' ct-error':'');}
  function cancel(show=true){serial++;pending=null;el('mps-preview').innerHTML='';if(show)message('Work order import cancelled. No plan data changed.');}
  async function review(p,fresh=false){
    const token=++serial;p.ticket=null;
    try{
      const ref=await reference(fresh);if(pending!==p||token!==serial)return;
      p.ref=ref;
      const ticket=B.preview(p.report,{asOf:p.asOf,source:p.source,at:new Date().toISOString()},ref.master||{});p.ticket=ticket;
      const result=ticket.result,changes=result.changes,unallocated=p.report.rows.filter(r=>r.unalloc).length;
      const n=kind=>changes.filter(c=>c.kind===kind).length;
      el('mps-preview').innerHTML=`<h3>Review ERP work orders</h3><p class="info-text">${esc(p.source)} · ${p.report.rows.length} orders · ${n('new')} new / ${n('updated')} updated / ${n('unchanged')} unchanged / ${n('not-seen')} not seen. ${unallocated} incoming orders remain unallocated.</p>
        <div class="ct-actions"><label>ERP snapshot date (confirm)<input type="date" class="ni" id="wo-asof" value="${esc(p.asOf)}" max="${today()}"></label><button class="add-btn" id="wo-review">Review again</button><button class="add-btn" id="wo-changes">Export changes CSV</button></div>
        <p class="info-text">Updates are matched by Work Order, not month. ERP dates, lines and quantities replace local edits for matching orders. Omitted orders are retained and flagged, never automatically closed or deleted. Completion Date and cumulative Complet. do not create due dates or daily actuals.</p>
        <p class="info-text">Masterdata: ${esc(ref.source?.source||'not available')}. ${ticket.unclassified.length} SKUs have no trusted master category; existing planner mappings are kept where available, otherwise they remain unclassified.</p>
        ${ticket.unclassified.length?`<details><summary>Review ${ticket.unclassified.length} SKUs without a trusted master category</summary><p>${ticket.unclassified.map(esc).join(', ')}</p></details>`:''}
        ${result.warnings.length?`<details><summary>${result.warnings.length} source warnings</summary><p>${result.warnings.map(esc).join('<br>')}</p></details>`:''}
        ${result.errors.length?`<div class="ct-status ct-error">${result.errors.slice(0,20).map(esc).join('<br>')}${result.errors.length>20?'<br>'+result.errors.length+' errors in total':''}</div>`:''}
        <div style="max-height:300px;overflow:auto;max-width:100%;" tabindex="0" aria-label="Work order change preview"><table class="gt"><thead><tr><th>Change</th><th>Work Order / SKU</th><th>Before</th><th>After</th><th>ERP remaining</th></tr></thead><tbody>${changes.slice(0,100).map(c=>`<tr><td>${esc(c.kind)}</td><td>${esc(c.job)}<br>${esc(c.sku)}</td><td>${esc(c.before?`${c.before.date} · ${c.before.line||'unallocated'} · ${fmt(c.before.qty)}`:'—')}</td><td>${esc(c.after?`${c.after.date} · ${c.after.line||'unallocated'} · ${fmt(c.after.qty)}`:'Retained; review missing export coverage')}</td><td>${fmt(c.remaining)}</td></tr>`).join('')}</tbody></table></div>
        ${changes.length>100?'<p class="info-text">First 100 changes shown. CSV includes every change.</p>':''}
        <label style="display:block;margin:12px 0;"><input type="checkbox" id="wo-approve"> I approve this ERP refresh, including replacement of matching local schedule edits${ticket.unclassified.length?' and the listed unresolved Masterdata categories':''}.</label>
        <div class="ct-actions"><button class="add-btn" id="wo-apply" disabled>Apply work order refresh</button><button class="add-btn" id="wo-cancel">Cancel</button></div>`;
      el('wo-asof').onchange=e=>{p.asOf=e.target.value;review(p);};
      el('wo-review').onclick=()=>review(p,true);
      el('wo-changes').onclick=()=>B.export([['Change','Work Order','SKU','Old date','Old line','Old quantity','New date','New line','New quantity','ERP remaining'],...changes.map(c=>[c.kind,c.job,c.sku,c.before?.date||'',c.before?.line||'',c.before?.qty??'',c.after?.date||'',c.after?.line||'',c.after?.qty??'',c.remaining??''])],'linesight_work_order_changes.csv');
      el('wo-approve').onchange=()=>{el('wo-apply').disabled=result.errors.length>0||!el('wo-approve').checked||p.asOf>today();};
      el('wo-cancel').onclick=()=>cancel();
      el('wo-apply').onclick=async()=>{
        if(busy||pending!==p||p.ticket!==ticket||result.errors.length||!el('wo-approve').checked)return;
        if(p.asOf>today()){message('The ERP snapshot date cannot be in the future.',true);return;}
        busy=true;el('wo-apply').disabled=true;el('mps-file').disabled=true;
        try{
          const current=await reference(true);if(pending!==p||p.ticket!==ticket)return;
          if(signature(current)!==signature(ref)){await review(p,true);message('Masterdata changed. Review the refreshed preview and approve again.',true);return;}
          B.commit(ticket,true);pending=null;el('mps-preview').innerHTML='';message('ERP work orders saved. Open MPS for the remaining-work completion forecast.');
        }catch(e){message('Work orders were not applied: '+e.message,true);if(pending===p)el('wo-apply').disabled=false;}
        finally{busy=false;el('mps-file').disabled=false;}
      };
      message('Review the snapshot date, changes and unallocated orders before Apply.');
    }catch(e){if(pending===p)message('Could not prepare work orders: '+e.message,true);}
  }
  async function preview(matrix,source){
    if(busy)return;cancel(false);
    try{const p={report:W.parse(matrix),source,asOf:today()};pending=p;await review(p);}
    catch(e){message('Could not read work orders: '+e.message,true);}
  }
  const labels={estimated:'Estimated',unallocated:'Unallocated',review:'Review required',horizon:'Beyond horizon / no capacity','no-open-work':'No open work',excluded:'Outside ERP queue',unavailable:'Unavailable'};
  function forecastRows(model){
    const month=B.month(),rows=B.rows().filter(r=>{const [y,m]=r.date.split('-').map(Number);return `${y}-${m-1}`===month;});
    return rows.map(r=>({...r,forecast:model.byIndex.get(r.index)})).filter(r=>(!statusFilter||r.forecast?.code===statusFilter)&&(!search||[r.job,r.sku,r.line].some(v=>String(v||'').toLowerCase().includes(search))));
  }
  function csvRows(){return [['Work Order','SKU','Line','Planned start','Full planned units','Remaining units','Remaining source','ERP snapshot date','ERP status','Estimated start','Estimated completion','Forecast status','Detail','Forecast from','Forecast end','Capacity basis','Queue source','ERP Completion Date (untrusted)'],...visible.map(r=>[r.job,r.sku,r.line,r.date,r.qty,r.forecast?.remaining??'',r.erpWorkOrder?'ERP snapshot':'MPS actuals / plan',r.erpWorkOrder?.asOf||'',r.erpWorkOrder?.status||'',r.forecast?.start||'',r.forecast?.date||'',r.forecast?.code||'',r.forecast?.detail||'',lastForecast.from,lastForecast.end,lastForecast.basis||'',lastForecast.scope,r.erpWorkOrder?.completionDate||''])];}
  function renderForecast(model){
    if(!model)model=B.forecast();lastForecast=model;visible=forecastRows(model);
    const pages=Math.max(1,Math.ceil(visible.length/50));page=Math.min(page,pages-1);
    el('mps-forecast-view').innerHTML=`<div class="ct-actions"><label>Full-day capacity from<input class="ni" type="date" id="wo-forecast-from" value="${esc(model.from)}"></label><label>Horizon<select class="si" id="wo-forecast-days">${[90,180,366].map(n=>`<option value="${n}" ${W.addDays(model.from,n-1)===model.end?'selected':''}>${n} days</option>`).join('')}</select></label><label>Queue source<select class="si" id="wo-forecast-scope"><option value="erp" ${model.scope==='erp'?'selected':''}>ERP work orders</option><option value="all" ${model.scope==='all'?'selected':''}>All MPS / what-if</option></select></label><label>Status<select class="si" id="wo-forecast-status"><option value="">All statuses</option>${Object.entries(labels).map(([k,v])=>`<option value="${k}" ${statusFilter===k?'selected':''}>${v}</option>`).join('')}</select></label><label>Job / SKU / line<input class="ni" id="wo-forecast-search" value="${esc(search)}"></label><button class="add-btn" id="wo-forecast-find">Search</button><button class="add-btn" id="wo-forecast-reset">Reset view</button><button class="add-btn" id="wo-forecast-export">Export forecast CSV</button></div>
      <p class="info-text">Selected-month batches; all-month capacity queue. ERP mode excludes legacy/manual MPS rows from the queue without deleting them or assuming completion. Estimates use remaining work and configured capacity, not material availability or workforce coverage. Due dates and actuals are unchanged; the grid above retains the full booked plan.</p>
      <details class="info-text"><summary>Calculation basis and limits</summary><p>Uses ERP Remain. as of each snapshot, or MPS remaining without an ERP snapshot. Capacity follows all active shifts, line OEE, weekly overrides, month-specific lines and the shutdown calendar. The ERP Shift label is informational, not an exclusive shift restriction. In-process orders lead the ready queue; otherwise effective release date, planned date, Sequence, ERP priority and stable plan order decide. Default starts tomorrow; selected days use their full capacity. Later transactions are not silently subtracted from an older work-order snapshot: refresh the ERP export for a new reported remainder. Estimates are neither promised deadlines nor actual completion dates and never earn adherence credit.</p></details>
      <p class="info-text">${visible.length} matching batches · ${visible.filter(r=>r.forecast?.date).length} estimated · ${visible.filter(r=>r.forecast?.code==='unallocated').length} unallocated. Horizon ends ${esc(model.end)}.</p>
      <div style="max-width:100%;max-height:470px;overflow:auto;" tabindex="0" aria-label="Estimated completion by work order"><table class="gt" style="min-width:1080px;"><thead><tr><th>Job / SKU</th><th>Line</th><th>ERP status / snapshot</th><th>Remaining</th><th>Estimated start</th><th>Estimated completion</th><th>Forecast / qualification</th><th></th></tr></thead><tbody>${visible.slice(page*50,page*50+50).map(r=>`<tr><td>${esc(r.job||'—')}<br>${esc(r.sku)}</td><td>${esc(r.unalloc?'Unallocated':r.line)}</td><td>${esc(r.erpWorkOrder?.status||r.status||'—')}<br>${esc(r.erpWorkOrder?.asOf||'MPS actuals / plan')}</td><td>${fmt(r.forecast?.remaining)}</td><td>${esc(r.forecast?.start||'—')}</td><td>${esc(r.forecast?.date||'—')}</td><td>${esc(labels[r.forecast?.code]||'Unavailable')}<br><small>${esc(r.forecast?.detail||'')}</small></td><td><button class="add-btn" data-forecast-open="${r.index}">${r.unalloc?'Open tray':'Open batch'}</button></td></tr>`).join('')||'<tr><td colspan="8">No batches match this month and filter. Import ERP work orders in Data Hub, or reset the view.</td></tr>'}</tbody></table></div>
      <div class="ct-actions"><button class="add-btn" id="wo-forecast-prev" ${page===0?'disabled':''}>Previous</button><span>Page ${page+1} / ${pages}</span><button class="add-btn" id="wo-forecast-next" ${page+1>=pages?'disabled':''}>Next</button></div><div id="wo-forecast-message" role="status" class="ct-status"></div>`;
    el('wo-forecast-status').onchange=e=>{statusFilter=e.target.value;page=0;renderForecast(model);};
    const find=()=>{search=el('wo-forecast-search').value.trim().toLowerCase();page=0;renderForecast(model);};el('wo-forecast-find').onclick=find;
    el('wo-forecast-search').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();find();}};
    el('wo-forecast-reset').onclick=()=>{statusFilter='';search='';page=0;renderForecast(model);};
    const calculate=()=>{try{B.setForecast(el('wo-forecast-from').value,el('wo-forecast-days').value,el('wo-forecast-scope').value);}catch(e){el('wo-forecast-message').textContent=e.message;}};
    el('wo-forecast-from').onchange=calculate;el('wo-forecast-days').onchange=calculate;el('wo-forecast-scope').onchange=calculate;
    el('wo-forecast-export').onclick=()=>B.export(csvRows());
    el('wo-forecast-prev').onclick=()=>{page=Math.max(0,page-1);renderForecast(model);};el('wo-forecast-next').onclick=()=>{page=Math.min(pages-1,page+1);renderForecast(model);};
    el('mps-forecast-view').querySelectorAll('[data-forecast-open]').forEach(button=>button.onclick=()=>B.open(Number(button.dataset.forecastOpen)));
  }
  window.LineSightWorkOrderUI={preview,cancel,renderForecast,csvRows};
  renderForecast();
})();
