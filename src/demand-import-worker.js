'use strict';
importScripts('../vendor/xlsx.full.min.js','control-tower.js?v=20261202-2','demand-import.js?v=20261127-1');
self.onmessage=async function(event){
  try{
    const {file}=event.data;
    if(file.size>100*1024*1024)throw Error('Demand import is limited to 100 MB.');
    const workbook=XLSX.read(await file.arrayBuffer(),{type:'array',cellDates:false,cellFormula:false,cellHTML:false});
    const sheets=workbook.SheetNames.map(name=>({name,matrix:XLSX.utils.sheet_to_json(workbook.Sheets[name],{header:1,defval:null,raw:true,range:0})}));
    self.postMessage({result:LineSightDemandImport.discover(sheets)});
  }catch(e){self.postMessage({error:e.message||'Could not read the demand report.'});}
};
