(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LineSightFolderImport=api;})(typeof self!=='undefined'?self:globalThis,function(){
  'use strict';
  const SOURCES=[{key:'master',label:'Masterdata',section:'master'},{key:'workorders',label:'Work orders / MPS',section:'workorders'},{key:'production',label:'Production completion',section:'production'},{key:'stock',label:'Stock on hand',section:'stock'},{key:'demand',label:'Demand',section:'demand'}];
  const supported=name=>!String(name).startsWith('~$')&&/\.(xlsx|xlsm|xls|csv)$/i.test(name);
  const norm=v=>String(v??'').trim().toLowerCase().replace(/[\s_-]+/g,'');
  // Match the existing demand reader's textual months and typed Excel dates.
  const monthHeader=v=>/^\d{4}[-/.](0?[1-9]|1[0-2])$/.test(String(v).trim())||(typeof v==='number'&&Number.isFinite(v)&&v>1&&v<100000)||(v instanceof Date&&!Number.isNaN(v.getTime()));
  function detect(sheets){
    const hits=[];
    sheets.forEach((s,si)=>s.matrix.slice(0,25).forEach(row=>{
      const h=new Set(row.map(norm)),has=(...names)=>names.every(n=>h.has(norm(n)));
      if(has('Item Code2','Type'))hits.push({kind:'master',sheet:si});
      if(has('Work Order','Assembly','WO Status','UOM','Start','Complet.','Remain.','Planned Start Date','Manufacturing Dep'))hits.push({kind:'workorders',sheet:si});
      if(has('Internal ID','Transaction Date','Item','Quantity','Type'))hits.push({kind:'production',sheet:si});
      if(has('Item','Location','On Hand','Available'))hits.push({kind:'stock',sheet:si});
      if(has('Item Code')&&(has('Scheduled Ship Date Bucket','Open Quantity')||row.some(monthHeader)))hits.push({kind:'demand',sheet:si});
    }));
    const kinds=[...new Set(hits.map(h=>h.kind))];
    if(kinds.length>1)return {kind:null,error:'Several report types in one workbook. Export one source per file or use the manual import.'};
    if(!kinds.length)return {kind:null,error:'Report columns not recognised. Use one of the standard ERP exports or the manual import.'};
    const kind=kinds[0];
    if(kind!=='demand'&&!hits.some(h=>h.kind===kind&&h.sheet===0))return {kind:null,error:'ERP report is not on the first worksheet. Move it to the first sheet or export that sheet separately.'};
    return {kind,error:''};
  }
  function rows(files,choices={},receipts={}){
    return SOURCES.map(source=>{
      const candidates=files.filter(f=>f.kind===source.key&&!f.error),selected=candidates.length===1?candidates[0]:candidates.find(f=>f.id===choices[source.key]);
      return {...source,candidates,selected: selected||null,receipt:receipts[source.key]||null,state:!candidates.length?'missing':!selected?'choose':'ready'};
    });
  }
  function same(receipt,file,target,reportDate=''){
    return !!(receipt&&file&&target&&receipt.hash===file.hash&&receipt.target===target&&(receipt.reportDate||'')===reportDate);
  }
  function receipt(kind,file,target,reportDate='',at=new Date().toISOString()){
    if(!SOURCES.some(s=>s.key===kind)||!file?.hash||!target)throw Error('A successful import and current destination signature are required.');
    return {kind,hash:file.hash,source:file.name,target,reportDate,at};
  }
  return {SOURCES,supported,detect,rows,same,receipt};
});
