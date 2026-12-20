import {api} from '../api.js';
import {jsonRequest} from './forms.js';

// The Worker cannot read PDFs, so a staff browser reads their words with the bundled pdf.js and sends them for searching inside files.
const assets=new URL('../assets/pdfjs/5.7.284/',import.meta.url);
const maxPages=300,maxChars=100000,maxBytes=25_000_000;
let pdfjs;
export async function pdfText(data){
  pdfjs??=await import('../assets/pdfjs/5.7.284/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',assets).href;
  const pdf=await pdfjs.getDocument({data,isEvalSupported:false,cMapUrl:new URL('cmaps/',assets).href,cMapPacked:true,
    standardFontDataUrl:new URL('standard_fonts/',assets).href,wasmUrl:new URL('wasm/',assets).href,iccUrl:new URL('iccs/',assets).href}).promise;
  try{
    let text='';
    for(let page=1;page<=Math.min(pdf.numPages,maxPages)&&text.length<maxChars;page++){
      // Read the text stream directly: getTextContent iterates it with for await, which Safari's streams do not support.
      const reader=(await pdf.getPage(page)).streamTextContent().getReader();
      for(;;){
        const {value,done}=await reader.read();
        if(done)break;
        text+=(value?.items??[]).map(item=>item.str??'').join(' ')+' ';
      }
      text+='\n';
    }
    return text.slice(0,maxChars);
  }finally{pdf.destroy();}
}
const isPdf=name=>/\.pdf$/i.test(name);
// Reads a PDF in the Library (or the File just uploaded) and indexes its words. Errors are left quiet: the file still opens.
export async function indexPdf(id,file=null){
  try{
    const bytes=file?new Uint8Array(await file.arrayBuffer()):await fetch('/api/staff/library/'+id,{cache:'no-store'}).then(r=>r.ok?r.arrayBuffer():null).then(b=>b&&new Uint8Array(b));
    if(!bytes||bytes.length>maxBytes)return false;
    const text=await pdfText(bytes);
    await api('staff/library/'+id,jsonRequest('PUT',{action:'text',text}));
    return true;
  }catch{return false;}
}
export const indexUploadedPdf=(file,id)=>{if(id&&isPdf(file.name)&&file.size<=maxBytes)void indexPdf(id,file);};
// While the Library is open and idle, PDFs nobody has read yet are read a few at a time.
export async function indexWaitingPdfs(stillWanted,limit=10){
  const {ids=[]}=await api('staff/library?pdf-text=1').catch(()=>({}));
  for(const id of ids.slice(0,limit)){if(!stillWanted())return;await indexPdf(id);}
}
