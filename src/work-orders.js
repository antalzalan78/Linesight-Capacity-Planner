(function(root,factory){
  const api=factory(typeof module==='object'&&module.exports?require('./control-tower.js'):root.LineSightTower,typeof module==='object'&&module.exports?require('./production.js'):root.LineSightProduction);
  if(typeof module==='object'&&module.exports)module.exports=api;else root.LineSightWorkOrders=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(T,P){
  'use strict';
  const text=v=>String(v??'').trim(),copy=v=>JSON.parse(JSON.stringify(v));
  const header=v=>text(v).toLowerCase().replace(/\s+/g,' ');
  const terminal=s=>/^(closed|completed?|built|cancelled|canceled)$/i.test(text(s));
  const active=s=>/^(planned|released|in process)$/i.test(text(s));
  const inProcess=s=>/^in process$/i.test(text(s));
  function date(v){
    if(P.validDate(v))return v;
    if(v instanceof Date&&!Number.isNaN(v.getTime()))return `${v.getFullYear()}-${String(v.getMonth()+1).padStart(2,'0')}-${String(v.getDate()).padStart(2,'0')}`;
    const m=/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text(v));
    const iso=m?`${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`:'';
    return P.validDate(iso)?iso:null;
  }
  function addDays(iso,n){const d=new Date(iso+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
  function parse(matrix){
    const at=matrix.slice(0,25).findIndex(r=>r.some(h=>header(h)==='work order'));
    if(at<0)throw Error('Work Order header not found. Use the ERP Work Order Monitor export.');
    const head=matrix[at],columns=new Map(),errors=[],warnings=[],rows=[];
    head.forEach((v,i)=>{const h=header(v);if(!h)return;if(columns.has(h))errors.push('Duplicate column: '+text(v));columns.set(h,i);});
    const required=['Work Order','Assembly','WO Status','UOM','Start','Complet.','Remain.','Planned Start Date','Manufacturing Dep'];
    required.forEach(h=>{if(!columns.has(header(h)))errors.push('Missing column: '+h);});
    if(errors.length)return {rows,errors,warnings};
    const get=(r,n)=>r[columns.get(header(n))]??'',seen=new Set();
    matrix.slice(at+1).forEach((r,i)=>{
      if(!r.some(v=>text(v)))return;
      const sourceRow=at+i+2,job=T.job(get(r,'Work Order')),sku=T.sku(get(r,'Assembly')),start=date(get(r,'Planned Start Date'));
      const qty=T.number(get(r,'Start')),completed=T.number(get(r,'Complet.')),remaining=T.number(get(r,'Remain.'));
      const status=text(get(r,'WO Status')),unit=text(get(r,'UOM')),department=text(get(r,'Manufacturing Dep'));
      const fail=reason=>errors.push('Row '+sourceRow+': '+reason);
      if(!job||job==='-')fail('missing Work Order.');
      if(seen.has(job))fail('duplicate Work Order '+job+'. One row per order is required.');seen.add(job);
      if(!sku)fail('missing Assembly / SKU.');
      if(!start)fail('invalid Planned Start Date (DD-MM-YYYY).');
      if(!status)fail('missing WO Status.');
      if(!/^ea$/i.test(unit))fail('unsupported UOM '+unit+'; expected ea.');
      if(department!=='CFC')fail('department '+(department||'(missing)')+' is outside the CFC planning scope.');
      if([qty,completed,remaining].some(v=>!Number.isSafeInteger(v)||v<0))fail('Start, Complet. and Remain. must be nonnegative whole units.');
      if(qty===0&&remaining>0)fail('remaining work has no positive planned quantity.');
      const rawLine=text(get(r,'Machine line')),match=/^CFC-L([1-8])$/i.exec(rawLine);
      const line=match?'Line'+match[1]:/^Line[1-8]$/i.test(rawLine)?'Line'+rawLine.slice(-1):'';
      if(rawLine&&!line)warnings.push('Row '+sourceRow+': unknown line '+rawLine+'; retained as unallocated.');
      if(qty!==completed+remaining)warnings.push('Row '+sourceRow+': reported quantities do not reconcile; explicit Remain. is retained. Review scrap/rejections.');
      if(!active(status)&&!terminal(status))warnings.push('Row '+sourceRow+': unrecognised status '+status+'; forecast requires review.');
      rows.push({job,sku,date:start,line,qty,unalloc:!line,status,sourceRow,name:text(get(r,'Assembly Description')),
        erp:{completed,remaining,status,rawLine,shift:text(get(r,'Shift')),priority:T.number(get(r,'Order Pirority')),
          plannedStart:start,startDate:date(get(r,'Start Date')),completionDate:text(get(r,'Completion Date')),
          scrap:T.number(get(r,'Scrapp.')),rejected:T.number(get(r,'Reject.')),department,unit}});
    });
    if(!rows.length)errors.push('No work orders found.');
    return {rows,errors,warnings};
  }
  function upsert(batches,report,{asOf,source='',at=new Date().toISOString()}={}){
    const out=copy(batches),errors=[...(report.errors||[])],warnings=[...(report.warnings||[])],changes=[];
    if(!P.validDate(asOf))errors.push('A valid ERP snapshot date is required.');
    if(batches.some(r=>r.erpWorkOrder?.asOf>asOf))errors.push('This snapshot is older than saved ERP work order data.');
    const oldByJob=new Map();out.forEach((r,index)=>{const j=T.job(r.job);if(!oldByJob.has(j))oldByJob.set(j,[]);oldByJob.get(j).push(index);});
    for(const row of report.rows||[]){
      const hits=oldByJob.get(row.job)||[];
      if(hits.length>1){errors.push('Job '+row.job+': multiple existing MPS rows; resolve before refreshing.');continue;}
      const old=hits.length?out[hits[0]]:null;
      if(old&&T.sku(old.sku)!==row.sku){errors.push('Job '+row.job+': SKU differs from the existing MPS.');continue;}
      if(old?.erpWorkOrder?.asOf>asOf){errors.push('Job '+row.job+': this snapshot is older than its saved ERP snapshot.');continue;}
      const next={...(old||{}),date:row.date,line:row.line,sku:row.sku,qty:row.qty,job:row.job,unalloc:row.unalloc};
      if(!old)next.status=row.status;
      const previous=old?.erpWorkOrder;
      const snapshot={...row.erp,asOf,source,importedAt:at,missingFromLatest:false};
      const changed=!old||['date','line','qty','unalloc'].some(k=>old[k]!==next[k])||
        JSON.stringify(previous?.snapshot||null)!==JSON.stringify(row.erp);
      next.erpWorkOrder={...snapshot,snapshot:copy(row.erp),firstSeen:previous?.firstSeen||{date:row.date,line:row.line,qty:row.qty,asOf},
        history:previous?.history||[]};
      if(previous&&changed)next.erpWorkOrder.history=[...next.erpWorkOrder.history,{asOf:previous.asOf,date:old.date,line:old.line,qty:old.qty,snapshot:previous.snapshot}].slice(-10);
      changes.push({job:row.job,sku:row.sku,kind:!old?'new':changed?'updated':'unchanged',before:old?{date:old.date,line:old.line,qty:old.qty}:null,after:{date:row.date,line:row.line,qty:row.qty},remaining:row.erp.remaining});
      if(old)out[hits[0]]=next;else out.push(next);
    }
    const incoming=new Set((report.rows||[]).map(r=>r.job));
    for(const r of out)if(r.erpWorkOrder&&!incoming.has(T.job(r.job))){
      r.erpWorkOrder.missingFromLatest=true;
      changes.push({job:r.job,sku:r.sku,kind:'not-seen',before:{date:r.date,line:r.line,qty:r.qty},after:null});
    }
    if(errors.length)return {batches:copy(batches),changes,errors,warnings};
    out.sort((a,b)=>a.date.localeCompare(b.date)||a.line.localeCompare(b.line));
    return {batches:out,changes,errors,warnings};
  }
  // A finite, day-bucketed queue. Capacities and loads use the same units.
  // Missing workload blocks later jobs on that line rather than freeing capacity.
  function forecast(items,capacities,{from,days=180}={}){
    if(!P.validDate(from)||!Number.isInteger(days)||days<1||days>366)throw Error('Invalid forecast start or horizon.');
    const end=addDays(from,days-1),results=new Map(),queues=new Map();
    for(const item of items){
      const result={index:item.index,date:null,start:null,remaining:item.remaining,code:'unavailable',detail:''};results.set(item.index,result);
      if(item.excluded){result.code='excluded';result.detail=item.excluded;continue;}
      if(item.remaining===0&&!item.blocked){result.code='no-open-work';result.detail='No reported remaining work; not an actual completion date.';continue;}
      if(!item.line||item.unalloc){result.code='unallocated';result.detail='Assign a production line before estimating completion.';continue;}
      if(!queues.has(item.line))queues.set(item.line,[]);
      queues.get(item.line).push({...item,result,release:P.validDate(item.release)?(item.release<from?from:item.release):from,
        blocked:item.blocked||(!P.validDate(item.release)?'Planned start is missing or invalid.':null)||(!Number.isFinite(item.load)||item.load<=0?'Remaining workload or production rate is unavailable.':null),left:item.load});
    }
    for(const [line,queue] of queues){
      queue.sort((a,b)=>a.release.localeCompare(b.release)||Number(!!b.inProcess)-Number(!!a.inProcess)||text(a.planned).localeCompare(text(b.planned))||
        (a.seq??Infinity)-(b.seq??Infinity)||(a.priority??Infinity)-(b.priority??Infinity)||a.index-b.index);
      let blocked=false,head=0;
      for(let d=from;d<=end&&head<queue.length;d=addDays(d,1)){
        let available=capacities[line]?.[d]??0;
        if(!Number.isFinite(available)||available<0)available=0;
        while(head<queue.length){
          const item=queue[head];if(item.release>d)break;
          if(blocked||item.blocked){blocked=true;item.result.code='review';item.result.detail=item.blocked||'An earlier order on this line has unresolved workload.';head++;continue;}
          if(available<=0)break;
          if(!item.result.start)item.result.start=d;
          const used=Math.min(item.left,available);item.left-=used;available-=used;
          if(item.left<=1e-8){item.result.date=d;item.result.code='estimated';item.result.detail='Capacity-based estimate, not a due date or actual completion.';head++;}else break;
        }
      }
      queue.slice(head).forEach(item=>{item.result.code=blocked||item.blocked?'review':'horizon';item.result.detail=item.blocked|| (blocked?'An earlier order on this line requires review.':'Insufficient configured capacity before '+end+'.');});
    }
    return {from,end,rows:[...results.values()]};
  }
  return {parse,upsert,forecast,date,addDays,terminal,active,inProcess};
});
