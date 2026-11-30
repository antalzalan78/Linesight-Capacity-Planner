(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./production.js'),require('./control-tower.js'));
  else root.LineSightReconciliation=factory(root.LineSightProduction,root.LineSightTower);
})(typeof self!=='undefined'?self:globalThis,function(P,T){
  'use strict';
  const pairKey=(job,sku)=>JSON.stringify([T.job(job),T.sku(sku)]);
  const valid=P.validDate;
  const sum=rows=>rows.reduce((n,r)=>n+r.qty,0);
  // Read-only projection of the retained ERP store. Internal ID is counted
  // once, signed reversals remain signed, and future records are excluded.
  function aggregate(records,{asOf,department=T.CFC,jobs,source=null,pending=false}={}){
    if(!valid(asOf))throw Error('Invalid reconciliation cutoff.');
    const wanted=jobs?new Set(jobs.map(T.job)):null,ids=new Map(),conflicts=new Map();
    const conflict=(row,detail)=>{if(!department||row.department===department)conflicts.set(pairKey(row.job,row.sku),detail);};
    for(const row of records){
      const job=T.job(row.job),sku=T.sku(row.sku);
      if((wanted&&!wanted.has(job))||!valid(row.date)||row.date>asOf)continue;
      const signature=JSON.stringify([job,sku,row.date,row.qty,row.department]);
      const id=String(row.id||'');
      if(!id||!Number.isFinite(row.qty)){conflict(row,'Invalid ERP ID / quantity');continue;}
      const previous=ids.get(id);
      if(previous&&previous.signature!==signature){
        previous.conflict=true;conflict(previous.row,'Conflicting ERP Internal ID');conflict(row,'Conflicting ERP Internal ID');
      }else if(!previous)ids.set(id,{row:{...row,job,sku},signature,conflict:false});
    }
    const included=new Map(),outside=new Map();
    for(const {row:r,conflict} of ids.values()){
      if(conflict)continue;
      const map=!department||r.department===department?included:outside,key=pairKey(r.job,r.sku);
      if(!map.has(key))map.set(key,{key,job:r.job,sku:r.sku,qty:0,records:0,first:r.date,last:r.date,departments:[],days:[]});
      const g=map.get(key);g.qty+=r.qty;g.records++;g.first=g.first<r.date?g.first:r.date;g.last=g.last>r.date?g.last:r.date;
      if(!g.departments.includes(r.department))g.departments.push(r.department);
      g.days.push({date:r.date,qty:r.qty});
    }
    for(const map of [included,outside])for(const g of map.values()){
      if(map===included&&!Number.isFinite(g.qty))conflicts.set(g.key,'ERP quantity total is outside the supported numeric range');
      const days=new Map();for(const d of g.days)days.set(d.date,(days.get(d.date)||0)+d.qty);
      g.days=[...days].sort(([a],[b])=>a.localeCompare(b)).map(([date,qty])=>({date,qty}));
    }
    return {status:records.length||source?'ready':'missing',asOf,department,source,pending,
      pairs:[...included.values()],outside:[...outside.values()],conflicts:[...conflicts].map(([key,detail])=>({key,detail}))};
  }
  function completionDate(days,planned){
    const byDate=new Map();for(const r of days)byDate.set(r.date,(byDate.get(r.date)||0)+r.qty);
    let total=0,completed='';for(const [date,qty] of [...byDate].sort(([a],[b])=>a.localeCompare(b))){total+=qty;if(total>=planned){if(!completed)completed=date;}else completed='';}return completed;
  }
  function build(batches,ledger,erp,{start,end,asOf}){
    const planGroups=new Map(),jobCounts=new Map(),selected=new Map();
    batches.forEach((r,i)=>{
      const job=T.job(r.job),sku=T.sku(r.sku),key=job&&sku?pairKey(job,sku):'missing:'+i;
      if(job)jobCounts.set(job,(jobCounts.get(job)||0)+1);
      if(!planGroups.has(key))planGroups.set(key,[]);planGroups.get(key).push(r);
      if(r.date>=start&&r.date<=end){if(!selected.has(key))selected.set(key,[]);selected.get(key).push({...r,index:r.index??i});}
    });
    const pairs=new Map((erp?.pairs||[]).map(r=>[r.key,r])),outside=new Map((erp?.outside||[]).map(r=>[r.key,r])),conflicts=new Map((erp?.conflicts||[]).map(r=>[r.key,r.detail]));
    const available=erp?.status==='ready',rows=[];
    for(const [key,plans] of selected){
      const first=plans[0],all=planGroups.get(key),job=T.job(first.job),sku=T.sku(first.sku),duplicateJob=(jobCounts.get(job)||0)>1;
      const exact=pairs.get(key),elsewhere=outside.get(key),conflict=conflicts.get(key),otherSkus=(erp?.pairs||[]).filter(p=>p.job===job&&p.sku!==sku).map(p=>p.sku);
      const planned=all.length===1&&Number.isFinite(first.qty)&&first.qty>0?first.qty:null;
      const erpQty=available&&exact&&!conflict?exact.qty:null,observed=erpQty!==null;
      const entries=duplicateJob?[]:P.entries({...first,job},ledger),undated=entries.some(e=>!valid(e.date)&&e.qty!==0),dated=entries.filter(e=>valid(e.date)&&e.date<=asOf);
      const plannerQty=!duplicateJob&&!undated&&dated.length?sum(dated):null;
      let matchCode='matched',matching='Job / SKU matched';
      if(!job||!sku){matchCode='missing-key';matching='Job / SKU missing';}
      else if(duplicateJob){matchCode='duplicate-plan';matching='Duplicate Job in plan — review plan rows';}
      else if(conflict){matchCode='erp-conflict';matching=conflict;}
      else if(!available){matchCode='unavailable';matching=erp?.status==='loading'?'ERP data loading':erp?.status==='missing'?'No ERP production report':'ERP storage unavailable';}
      else if(!exact&&elsewhere){matchCode='department';matching='ERP match outside selected department';}
      else if(!exact&&otherSkus.length){matchCode='sku-mismatch';matching='Job found with another SKU';}
      else if(!exact){matchCode='not-found';matching='No matching ERP record through cutoff';}
      let productionCode='unconfirmed',production='No ERP confirmation';
      if(!available){productionCode='unavailable';production='ERP data unavailable';}
      else if(observed){
        if(erpQty<0){productionCode='reversal';production='Negative net ERP quantity';}
        else if(erpQty===0){productionCode='zero';production='Zero net ERP quantity';}
        else if(duplicateJob||planned===null){productionCode='recorded';production='ERP production recorded';}
        else if(erpQty>=planned){productionCode='completed';production='Completed — ERP confirmed';}
        else{productionCode='partial';production='Partially produced — ERP confirmed';}
      }
      const issues=[];
      if(!job)issues.push({code:'missing-job',label:'Job number missing'});
      if(!sku)issues.push({code:'missing-sku',label:'SKU missing'});
      if(plans.some(r=>!valid(r.dueDate)))issues.push({code:'missing-due',label:'Due date missing'});
      if(duplicateJob)issues.push({code:'duplicate-job',label:'Duplicate Job in plan'});
      if(planned===null)issues.push({code:'plan-quantity',label:all.length>1?'Several plan quantities — not automatically summed':'Planned quantity invalid'});
      const syncCode=observed&&!duplicateJob&&planned!==null?(erp?.pending?'pending':plannerQty===null?'missing':Math.abs(plannerQty-erpQty)>1e-7?'different':'aligned'):'unknown';
      const sync=({pending:'Shared MPS update pending',missing:'ERP actual not yet reflected in MPS',different:first.manualProduction?'MPS manual actual differs from ERP':'MPS actual differs from ERP',aligned:'MPS and ERP quantities agree',unknown:'Not comparable'})[syncCode];
      const dueDates=[...new Set(plans.filter(r=>valid(r.dueDate)).map(r=>r.dueDate))].sort(),missingDue=plans.some(r=>!valid(r.dueDate));
      const due=!missingDue&&dueDates.length===1?dueDates[0]:'',actualDate=observed&&!duplicateJob&&planned?completionDate(exact.days,planned):'';
      const remaining=observed&&!duplicateJob&&planned!==null?Math.max(0,planned-erpQty):null;
      const timing=!due?(missingDue?'Due date missing':'Several planned due dates — review plan split'):duplicateJob||planned===null?'On-time assessment unavailable — plan matching unresolved':actualDate?(actualDate<=due?'Completed on time':'Completed after due date'):due<asOf?(observed?'Past due — recorded quantity below plan':'Past due — ERP confirmation missing'):'Not yet due';
      rows.push({key,job,sku,indexes:plans.map(r=>r.index),planRows:all.length,jobPlanRows:jobCounts.get(job)||0,
        lines:[...new Set(plans.map(r=>r.line||''))],startDates:[...new Set(plans.map(r=>r.date))].sort(),dueDate:due,dueDates,
        plannedQty:planned,planQuantities:all.map(r=>r.qty),erpQty,erpRecords:exact?.records||0,lastErpDate:observed?exact.last:null,firstErpDate:observed?exact.first:null,
        plannerQty,variance:observed&&planned!==null&&!duplicateJob?erpQty-planned:null,remaining,actualDate,
        productionCode,production,matchCode,matching,issues,syncCode,sync,timing,otherSkus,outsideDepartments:elsewhere?.departments||[],
        detail:duplicateJob?'ERP quantity is shown once per Job / SKU. Review whether the plan rows are duplicates or a deliberate split.':conflict?conflict:elsewhere&&!exact?'Check the selected department before allocating actuals.':otherSkus.length&&!exact?'Other ERP SKUs: '+otherSkus.join(', '):'',
        attention:productionCode!=='completed'||issues.length>0||matchCode!=='matched'||!['aligned','unknown'].includes(syncCode),
        manual:!!first.manualProduction,undatedPlanner:undated});
    }
    return {rows,asOf,department:erp?.department??T.CFC,status:erp?.status||'unavailable',source:erp?.source||null,pending:!!erp?.pending};
  }
  return {pairKey,aggregate,build};
});
