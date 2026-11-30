(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./production.js'),require('./control-tower.js'),require('./production-reconciliation.js'));
  else root.LineSightOverview=factory(root.LineSightProduction,root.LineSightTower,root.LineSightReconciliation);
})(typeof self!=='undefined'?self:globalThis,function(P,T,R){
  'use strict';
  const valid=d=>typeof d==='string'&&P.validDate(d);
  const addDays=(d,n)=>new Date(Date.parse(d+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
  const age=(asOf,date)=>valid(date)?Math.round((Date.parse(asOf)-Date.parse(date))/86400000):null;
  const sum=(rows,field)=>rows.reduce((s,r)=>s+(Number(r[field])||0),0);
  const latest=values=>values.filter(valid).sort().at(-1)||null;
  function scope({start,end,today,focus}){
    if(!valid(start)||!valid(end)||!valid(today)||start>end)throw Error('Invalid overview period.');
    focus=valid(focus)&&focus>=start&&focus<=end?focus:today<start?start:today>end?end:today;
    const weekday=new Date(focus+'T12:00:00Z').getUTCDay(),monday=addDays(focus,-((weekday+6)%7));
    return {start,end,today,focus,asOf:focus<today?focus:today,weekStart:monday<start?start:monday,weekEnd:addDays(monday,6)>end?end:addDays(monday,6),future:focus>today};
  }
  // Same FIFO load model as the MPS grid. Start-day quantities are spread over
  // actual available line-days; completed actuals do not rewrite the plan.
  function schedule(batches,calendars,start,end){
    const days=[],lines=[];for(let d=start;d<=end;d=addDays(d,1))days.push(d);
    const daily=Object.fromEntries(days.map(d=>[d,0])),invalid=[];
    for(const line of calendars){
      const rows=batches.filter(r=>!r.unalloc&&r.line===line.name&&r.date>=start&&r.date<=end)
        .slice().sort((a,b)=>a.date.localeCompare(b.date)||(a.seq??1e9)-(b.seq??1e9));
      const queue=[];let capacity=0,load=0,spillUnits=0;
      for(const date of days){
        for(const r of rows.filter(r=>r.date===date)){
          if(!(r.load>0)||!(r.qty>0)){invalid.push(r);continue;}
          queue.push({r,left:r.load});load+=r.load;
        }
        let available=Math.max(0,Number(line.days[date])||0);capacity+=available;
        for(const entry of queue){
          const used=Math.min(entry.left,available);entry.left-=used;available-=used;
          daily[date]+=entry.r.qty*used/entry.r.load;
          if(available<=0)break;
        }
      }
      for(const entry of queue)spillUnits+=entry.r.qty*entry.left/entry.r.load;
      lines.push({name:line.name,load,capacity,spillLoad:sum(queue,'left'),spillUnits});
    }
    for(const r of batches)if(!r.unalloc&&r.date>=start&&r.date<=end&&!calendars.some(l=>l.name===r.line))invalid.push(r);
    return {daily:days.map(date=>({date,planned:daily[date]})),lines,invalid};
  }
  function freshness(label,date,asOf,warningDays,info={},target='erp'){
    const days=age(asOf,date);
    return {label,date:date||null,age:days,status:days===null?'missing':days>warningDays?'stale':'current',source:info.source||'',importedAt:info.at||null,dateBasis:info.dateBasis||'',target};
  }
  function erp(data,{asOf,department=T.CFC,jobs,reconciliationDepartment=department}={}){
    const snapshot=(data.stock||[]).filter(s=>valid(s.date)&&s.date<=asOf).slice().sort((a,b)=>b.date.localeCompare(a.date))[0]||null;
    const setup=T.monitorSetup(data.watch||[],data.monitors),panels=T.monitorResults(snapshot?.rows||[],setup);
    const groups=panels.flatMap(p=>p.groups.map(g=>({...g,panel:p.name,panelId:p.id})));
    let productionDate=null,records=0,unmapped=0;
    for(const r of data.transactions||[]){
      if(r.date>asOf||(department&&r.department!==department))continue;
      if(!productionDate||r.date>productionDate)productionDate=r.date;records++;if(!data.master?.items?.[r.sku])unmapped++;
    }
    return {status:'ready',stockDate:snapshot?.date||null,stockInfo:snapshot?{source:snapshot.source||'',at:snapshot.at||null,dateBasis:snapshot.dateBasis||''}:{},groups,
      productionDate,records,unmapped,department,imports:data.imports||{},masterItems:Object.keys(data.master?.items||{}).length,masterIssues:data.master?.issues?.length||0,
      reconciliation:{...R.aggregate(data.transactions||[],{asOf,department:reconciliationDepartment,jobs,source:data.imports?.transactions,pending:!!data.productionBridge?.pending}),
        departments:[...new Set([T.CFC,...(data.transactions||[]).map(r=>r.department).filter(Boolean)])].sort()}};
  }
  function build(input){
    const period=scope(input),{start,end,asOf}=period,batches=(input.batches||[]).map((r,index)=>({...r,index:r.index??index})),ledger=input.ledger||{};
    const plan=schedule(batches,input.calendars||[],start,end),facts=P.facts(batches,ledger),counts=P.matchCounts(batches);
    const inMonth=batches.filter(r=>r.date>=start&&r.date<=end),exceptions=[];
    const reconciliation=R.build(batches,ledger,input.erp?.reconciliation||{status:input.erp?.status||'loading'},{start,end,asOf});
    const byIndex=new Map(reconciliation.rows.flatMap(row=>row.indexes.map(index=>[index,row])));
    const add=(type,r,detail,remaining=null,signal='')=>{const row=byIndex.get(r.index);exceptions.push({type,index:r.index,job:r.job||'',sku:r.sku||'',line:r.line||'',date:r.date,dueDate:r.dueDate||'',qty:r.qty,remaining,detail,signal,
      production:row?.production||'No ERP confirmation',productionCode:row?.productionCode||'unconfirmed',planStatus:row?.issues.map(i=>i.label).join('; ')||'No plan-data issues',matching:row?.matching||'',erpQty:row?.erpQty??null,lastErpDate:row?.lastErpDate||null});};
    for(const r of inMonth){
      const row=byIndex.get(r.index),entries=P.entries(r,ledger),ambiguous=row?.matchCode==='duplicate-plan'||r.job&&counts.get(String(r.job).trim())>1,undated=entries.some(e=>!e.date&&e.qty!==0);
      const dated=sum(entries.filter(e=>valid(e.date)&&e.date<=asOf),'qty');
      const undatedDone=!entries.length&&/^(completed?|done|finished|closed|k[eé]sz|klaar|gereed)$/i.test(String(r.status||'').trim());
      const verified=row?.matchCode==='matched'&&row.erpQty!==null&&row.plannedQty!==null;
      const erpAvailable=input.erp?.reconciliation?.status==='ready';
      const remaining=verified?row.remaining:erpAvailable||ambiguous||undated||undatedDone?null:Math.max(0,r.qty-dated);
      if(ambiguous)add('data',r,'Duplicate Job number: review whether plan rows are repeated imports or a deliberate split. ERP quantity is not allocated to several batches.',null,'Duplicate Job in plan');
      if((undated||undatedDone)&&!verified)add('data',r,'The saved MPS completion has no date. This does not mean that ERP production did not happen.',null,'MPS completion date missing');
      if(!valid(r.dueDate))add('data',r,'Planned due date is missing. ERP-confirmed production remains valid; on-time adherence is not assessable.',remaining,'Due date missing');
      if(valid(r.dueDate)&&r.dueDate<asOf&&(!ambiguous&&(verified?remaining>0:erpAvailable||remaining>0&&!undatedDone)))add('overdue',r,verified?'Recorded net ERP quantity is below the planned quantity at the reporting cutoff.':'No complete ERP confirmation is matched at this cutoff. Check the ERP match, department and source coverage; missing records are not proof of no production.',remaining,verified?'Past due — ERP quantity below plan':'Past due — ERP confirmation missing');
      if(['sku-mismatch','department','erp-conflict','missing-key'].includes(row?.matchCode))add('data',r,row.detail||row.matching,remaining,row.matching);
      if(verified&&['missing','different','pending'].includes(row.syncCode))add('data',r,row.sync+'. Reconciliation is read-only; review the shared production import before changing MPS actuals.',row.remaining,'MPS / ERP actuals differ');
      if(r.unalloc&&remaining!==0&&!undatedDone)add('parked',r,'Not allocated to a production line / day.',remaining);
      if(plan.invalid.includes(r))add('schedule',r,'Line is unavailable or batch load cannot be calculated.',remaining);
    }
    const priority={overdue:0,schedule:1,parked:2,data:3};
    exceptions.sort((a,b)=>priority[a.type]-priority[b.type]||(a.dueDate||a.date).localeCompare(b.dueDate||b.date)||a.index-b.index);
    const daily=plan.daily.map(r=>{
      const actualFacts=r.date<=asOf?facts.filter(f=>f.date===r.date):[];
      return {...r,actual:actualFacts.length?sum(actualFacts,'qty'):null};
    });
    const compare=(from,to)=>{
      const rows=daily.filter(r=>r.date>=from&&r.date<=to),known=rows.filter(r=>r.actual!==null);
      const elapsed=rows.filter(r=>r.date<=asOf);
      return {planned:sum(rows,'planned'),plannedToCutoff:elapsed.length?sum(elapsed,'planned'):null,elapsedDays:elapsed.length,actual:known.length?sum(known,'actual'):null,recordedDays:known.length,days:rows.length};
    };
    const labor=(input.labor||[]).map(w=>({...w,gap:w.available===null?null:w.available-w.required}));
    const warningDays=Number.isFinite(input.warningDays)?Math.max(0,input.warningDays):2,erpState=input.erp||{status:'loading'};
    const completionDate=latest(facts.filter(f=>f.date&&f.date<=asOf).map(f=>f.date));
    const sources=[freshness('MPS completions',completionDate,asOf,warningDays,input.completionInfo||{},'production')];
    if(erpState.status==='ready'){
      sources.push(freshness('Stock snapshot',erpState.stockDate,asOf,warningDays,erpState.stockInfo));
      sources.push(freshness('ERP production'+(erpState.department?' · '+erpState.department:' · all departments'),erpState.productionDate,asOf,warningDays,erpState.imports.transactions));
    }
    const groups=erpState.groups||[],risks=groups.filter(g=>g.complete&&((g.gap!==null&&g.gap<0)||g.available<=0));
    const week=compare(period.weekStart,period.weekEnd),day=compare(period.focus,period.focus);
    return {period,plan,daily,day,week,exceptions,labor,sources,erp:erpState,groups,risks,reconciliation,
      unknownStock:groups.filter(g=>!g.complete),unsetSafety:groups.filter(g=>g.safetyStock===null),
      totals:{overdue:new Set(exceptions.filter(e=>e.type==='overdue').map(e=>e.index)).size,
        parked:new Set(exceptions.filter(e=>e.type==='parked').map(e=>e.index)).size,
        schedule:new Set(exceptions.filter(e=>e.type==='schedule').map(e=>e.index)).size,
        dataIssues:exceptions.filter(e=>e.type==='data').length,
        overloadedLines:plan.lines.filter(l=>l.spillLoad>1e-7).length,
        staffingWeeks:labor.filter(w=>w.gap!==null&&w.gap<0).length},
      month:P.metrics(batches,ledger,{start,end,asOf}),basis:input.basis||'units',warningDays,
      hasPlan:inMonth.length>0,completionInfo:input.completionInfo||null};
  }
  return {addDays,scope,schedule,freshness,erp,build};
});
