(function(root,factory){
  const api=factory(typeof module==='object'&&module.exports?require('./control-tower.js'):root.LineSightTower);
  if(typeof module==='object'&&module.exports)module.exports=api;else root.LineSightDemandImport=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(T){
  'use strict';
  const GROUPS=['soda','bottle','rental','ecom','access'];
  const text=v=>String(v??'').trim();
  const header=v=>text(v).toLowerCase().replace(/[\s_-]+/g,'');
  function month(v){
    const s=text(v),m=s.match(/^(\d{4})[-/.](\d{1,2})$/);
    if(m&&+m[1]>=1900&&+m[1]<=9999&&+m[2]>=1&&+m[2]<=12)return m[1]+'-'+m[2].padStart(2,'0');
    if(typeof v==='number'||v instanceof Date){const d=T.date(v);if(d)return d.slice(0,7);}
    return null;
  }
  function defaultGroup(label){
    return ({soda:'soda',sodamaker:'soda',sodamakers:'soda',bottle:'bottle',bottles:'bottle',rental:'rental',ecom:'ecom',ecommerce:'ecom',access:'access',accessory:'access',accessories:'access'})[header(label)]??null;
  }
  function parse(matrix){
    const at=matrix.slice(0,25).findIndex(r=>r.some(v=>header(v)==='itemcode'));
    if(at<0)throw Error('Item Code header not found in the first 25 rows. Use the SKU demand report.');
    const h=matrix[at],find=n=>h.findIndex(v=>header(v)===header(n)),skuCol=find('Item Code'),countryCol=find('Country Name'),descCol=find('Description');
    const months=h.map((v,i)=>({key:month(v),col:i})).filter(v=>v.key),dateCol=find('Scheduled Ship Date Bucket'),qtyCol=find('Open Quantity');
    const format=months.length?'pivot':dateCol>=0&&qtyCol>=0?'detail':null;
    if(!format)throw Error('Expected YYYY-MM month columns, or Scheduled Ship Date Bucket and Open Quantity.');
    const errors=[],warnings=[],rows=[],seen=new Set(),periods=new Set(months.map(v=>v.key));let blankCells=0,ignored=0,sourceRows=0;
    if(months.length!==periods.size)errors.push('Duplicate month columns are not allowed.');
    if(h.some(v=>/^\d{4}[-/.]\d{1,2}$/.test(text(v))&&!month(v)))errors.push('Invalid month column. Use YYYY-MM with a month from 01 to 12.');
    const names=h.map(header).filter(Boolean);if(new Set(names).size!==names.length)errors.push('Duplicate column headers are not allowed.');
    for(let i=at+1;i<matrix.length;i++){
      const r=matrix[i];if(!r.some(v=>v!==null&&v!==undefined&&text(v)!==''))continue;
      const code=text(r[skuCol]),country=text(r[countryCol]),description=text(r[descCol]);
      if(!code&&/^(?:grand\s+total|total|.*\s+total)$/i.test(country||description||text(r[0]))){ignored++;continue;}
      sourceRows++;
      if(!code){errors.push('Row '+(i+1)+': Item Code is missing.');continue;}
      const sku=T.sku(code);
      if(format==='pivot'){
        const key=JSON.stringify([country,sku]);
        if(seen.has(key)){errors.push('Row '+(i+1)+': repeated Country / Item Code in the monthly summary ('+code+').');continue;}seen.add(key);
      }
      const cells=format==='pivot'?months:[{key:month(r[dateCol]),col:qtyCol}];
      if(format==='detail'&&!cells[0].key){errors.push('Row '+(i+1)+': invalid Scheduled Ship Date Bucket.');continue;}
      for(const cell of cells){
        periods.add(cell.key);const raw=r[cell.col],blank=raw===null||raw===undefined||text(raw)==='';
        if(blank&&format==='pivot')blankCells++;
        const qty=blank&&format==='pivot'?0:T.number(raw);
        if(qty===null||!Number.isSafeInteger(qty)||qty<0){errors.push('Row '+(i+1)+', '+cell.key+': expected a non-negative whole Open Quantity.');continue;}
        rows.push({sku,country,description,month:cell.key,qty,row:i+1});
      }
    }
    if(!rows.length)errors.push('No demand records found.');
    if(blankCells)warnings.push(blankCells+' blank monthly cells represent zero open quantity in this pivot export.');
    return {format,rows,months:[...periods].sort(),sourceRows,ignored,blankCells,errors,warnings};
  }
  function discover(sheets){
    const candidates=[],rejected=[];
    for(const s of sheets){try{candidates.push({name:s.name,report:parse(s.matrix)});}catch(e){rejected.push({name:s.name,error:e.message});}}
    candidates.sort((a,b)=>(a.report.format==='pivot'?0:1)-(b.report.format==='pivot'?0:1));
    if(!candidates.length)throw Error(rejected.map(s=>s.name+': '+s.error).join(' '));
    return {candidates,rejected};
  }
  function aggregate(report,master,mapping={}){
    const totals=Object.fromEntries(report.months.map(m=>[m,Object.fromEntries(GROUPS.map(k=>[k,0]))]));
    const months=Object.fromEntries(report.months.map(m=>[m,{total:0,included:0,excluded:0}]));
    const categories=new Map(),issues=new Map(),errors=[...report.errors];let included=0,excluded=0;
    const itemKeys=new Set(report.rows.map(r=>r.sku));
    for(const sku of itemKeys){const item=master[sku];if(item?.group&&!['unclassified','conflicting masterdata'].includes(T.labelKey(item.group))){
      const key=T.labelKey(item.group);if(!categories.has(key))categories.set(key,{key,label:item.group,group:Object.hasOwn(mapping,key)?mapping[key]:defaultGroup(item.group),skus:0,qty:0});categories.get(key).skus++;
    }}
    for(const r of report.rows){
      const item=master[r.sku],cat=item&&categories.get(T.labelKey(item.group)),group=cat?.group;
      months[r.month].total+=r.qty;if(cat)cat.qty+=r.qty;
      if(group&&GROUPS.includes(group)){totals[r.month][group]+=r.qty;months[r.month].included+=r.qty;included+=r.qty;}
      else{
        months[r.month].excluded+=r.qty;excluded+=r.qty;
        const reason=!item?'Not found in Masterdata':!cat?'Missing / conflicting Masterdata Type':group===null||group===undefined?'Select a planner group for '+cat.label:'Category explicitly excluded';
        const key=JSON.stringify([r.sku,reason]);if(!issues.has(key))issues.set(key,{sku:r.sku,description:r.description,reason,qty:0,months:{}});
        const issue=issues.get(key);issue.qty+=r.qty;issue.months[r.month]=(issue.months[r.month]||0)+r.qty;
      }
    }
    if(!Object.keys(master).length)errors.push('Import Masterdata in Data Hub before applying SKU demand.');
    if([...categories.values()].some(c=>c.group===null||c.group===undefined))errors.push('Choose a planner group or Exclude for each Masterdata category.');
    if([...categories.values()].some(c=>c.group!==null&&c.group!==undefined&&c.group!==''&&!GROUPS.includes(c.group)))errors.push('Invalid planner product-group mapping.');
    if(!Number.isSafeInteger(included+excluded))errors.push('Demand total exceeds the supported whole-unit range.');
    return {totals,months,categories:[...categories.values()].sort((a,b)=>a.label.localeCompare(b.label)),issues:[...issues.values()],errors,included,excluded,skuCount:itemKeys.size};
  }
  // Pure replacement plan. Importing a complete monthly snapshot clears old
  // values for all five groups in those months, but never touches other months.
  function replacement(state,result,{useSource=true,info=null}={}){
    if(result.errors.length)throw Error(result.errors[0]);
    const pgDemand=JSON.parse(JSON.stringify(state.pgDemand||{})),demModeOvr={...state.demModeOvr};
    for(const [iso,groups] of Object.entries(result.totals)){
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(iso))throw Error('Invalid demand month.');
      const key=iso.slice(0,4)+'-'+(Number(iso.slice(5))-1);
      if(GROUPS.some(k=>!Number.isSafeInteger(groups[k])||groups[k]<0))throw Error('Invalid demand total.');
      pgDemand[key]={...groups};if(useSource)demModeOvr[key]='pg';
    }
    return {...state,pgDemand,demModeOvr,demandImportInfo:info};
  }
  return {GROUPS,month,defaultGroup,parse,discover,aggregate,replacement};
});
