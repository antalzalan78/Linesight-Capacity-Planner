'use strict';
importScripts('../vendor/xlsx.full.min.js','folder-import.js?v=20261204-1');
self.onmessage=async({data:{file}})=>{
  try{
    if(file.size>100*1024*1024)throw Error('File exceeds the 100 MB import limit.');
    const bytes=await file.arrayBuffer(),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    const book=XLSX.read(bytes,{type:'array',raw:true,cellDates:false,cellFormula:false,cellHTML:false,sheetRows:25});
    if(!book.SheetNames.length||book.SheetNames.length>30)throw Error('Use a workbook with 1–30 worksheets.');
    const sheets=book.SheetNames.map(name=>({name,matrix:XLSX.utils.sheet_to_json(book.Sheets[name],{header:1,defval:null,raw:true})}));
    self.postMessage({result:{...LineSightFolderImport.detect(sheets),hash}});
  }catch(e){self.postMessage({error:e.message||'The report could not be inspected.'});}
};
