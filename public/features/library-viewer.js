import {esc,icon,iconButton,showDialog} from '../ui.js';
import {savedName} from './library-files.js';
import {bindChatPdfViewer} from './pdf-reader.js';
import {createPhotoViewer} from './photo-viewer.js';

const types={mp3:'audio/mpeg',wav:'audio/wav',m4a:'audio/mp4',aac:'audio/aac',ogg:'audio/ogg',flac:'audio/flac',mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',m4v:'video/mp4'};
export const fileUrl=id=>'/api/staff/library/'+id;
async function read(row,signal){
  const response=await fetch(row.url??fileUrl(row.id),{signal,cache:'no-store'});
  if(!response.ok)throw new Error('File unavailable. Refresh the Library or check your access.');
  return response;
}

export function bindViewer(list,host,signal){
  const pdf=bindChatPdfViewer(list,host,{selector:'[data-library-pdf]',keyPrefix:'library-',backLabel:'Back to Library'});
  const photo=createPhotoViewer(host);
  signal.addEventListener('abort',()=>{pdf.close();photo.close();},{once:true});
  return async(row,link)=>{
    const ext=row.name.split('.').pop().toLowerCase();
    if(/^(png|jpe?g|gif|avif|webp|bmp)$/.test(ext)){
      photo.open(link.href,link,row.name,row.name);
      return;
    }
    const dialog=document.createElement('dialog'),life=new AbortController();
    dialog.className='staff-dialog library-viewer';
    dialog.setAttribute('aria-label',row.name);
    dialog.innerHTML=`<div class="staff-row"><h2>${esc(row.name)}</h2>
      <a class="icon-button" download="${esc(row.name)}" href="${link.href}" aria-label="Download file">${icon('download')}</a>
      ${iconButton('x','Close preview',{attributes:'autofocus'})}</div><div role="status">Loading…</div>`;
    host.append(dialog);
    const body=dialog.querySelector('[role=status]');
    const close=()=>dialog.close();
    dialog.querySelector('button').onclick=close;
    let url;const urls=[];
    signal.addEventListener('abort',close,{once:true});
    dialog.onclose=()=>{
      signal.removeEventListener('abort',close);
      life.abort();
      dialog.querySelector('video,audio')?.pause();
      if(url)URL.revokeObjectURL(url);
      for(const each of urls)URL.revokeObjectURL(each);
      dialog.remove();
    };
    showDialog(dialog);
    try{
      if(row.kind||Object.hasOwn(types,ext)){
        const media=document.createElement(row.kind??types[ext].split('/')[0]);
        media.controls=media.playsInline=true;
        media.onerror=()=>{
          // A file that stays in Google Drive may be over Google's limit for public downloads; open it there instead.
          if(row.drive_ref){
            body.innerHTML=`Google Drive is not letting ACS play this right now. <a href="https://drive.google.com/file/d/${encodeURIComponent(row.drive_ref)}/view" target="_blank" rel="noopener noreferrer">Open it in Google Drive</a>.`;
            return;
          }
          body.textContent='This browser cannot play the file. Download it to open it elsewhere.';
        };
        // Large recordings stream from their address rather than downloading whole first.
        if(row.url||row.bytes>20_000_000){
          media.preload='metadata';
          media.src=row.url??link.href;
          body.replaceChildren(media);
          return;
        }
        const bytes=await (await read(row,life.signal)).arrayBuffer();
        if(life.signal.aborted)return;
        url=URL.createObjectURL(new Blob([bytes],{type:types[ext]}));
        media.src=url;
        body.replaceChildren(media);
      }else if(/^(docx|xlsx|xlsm|pptx|csv|tsv)$/.test(ext)){
        const bytes=new Uint8Array(await (await read(row,life.signal)).arrayBuffer());
        if(life.signal.aborted)return;
        const preview=await officePreview(ext,bytes,urls);
        if(life.signal.aborted)return;
        body.replaceChildren(preview);
      }else if(/^(txt|md|json|log|vtt|srt)$/.test(ext)){
        const blob=await (await read(row,life.signal)).blob();
        const pre=document.createElement('pre');
        pre.tabIndex=0;
        pre.textContent=await blob.slice(0,500000).text();
        body.replaceChildren(pre);
        if(blob.size>500000)body.append('Showing the first 500 KB. Download for the complete file.');
      }else body.textContent='Preview unavailable for this format. Download the file to open it on your device.';
    }catch(error){if(!life.signal.aborted)body.textContent=error.message;}
  };
}

// A read-only look at an Office or CSV file, drawn from its own contents. Nothing in it can run or load from elsewhere.
const previewRows=500,previewColumns=40;
async function officePreview(ext,bytes,urls){
  const office=await import('../office-import.js');
  const article=document.createElement('article');
  article.className='office-preview';article.tabIndex=0;
  const pictureUrls=pictures=>new Map([...pictures].map(([path,picture])=>{
    const each=URL.createObjectURL(new Blob([picture.bytes],{type:picture.type}));urls.push(each);return [path,each];
  }));
  const table=rows=>{
    const shown=rows.slice(0,previewRows).map(row=>row.slice(0,previewColumns));
    const html='<div class="office-table"><table>'+shown.map((row,i)=>'<tr><th scope="row">'+(i+1)+'</th>'+row.map(cell=>'<td>'+esc(cell)+'</td>').join('')+'</tr>').join('')+'</table></div>';
    return html+(rows.length>previewRows||rows.some(row=>row.length>previewColumns)?'<p class="muted">Showing the first '+previewRows+' rows and '+previewColumns+' columns.</p>':'');
  };
  if(ext==='docx'){
    const {blocks,pictures}=await office.readWord(bytes);
    article.classList.add('office-page');
    article.innerHTML=office.blocksToHtml(blocks,pictureUrls(pictures))||'<p class="muted">This document is empty.</p>';
  }else if(ext==='pptx'){
    const {slides,pictures}=await office.readPresentation(bytes),links=pictureUrls(pictures);
    article.innerHTML='<ol class="office-slides">'+slides.map((slide,i)=>'<li><section aria-label="Slide '+(i+1)+'"><small>'+(i+1)+'</small>'+
      (slide.title?'<h3>'+esc(slide.title)+'</h3>':'')+(slide.body?'<p>'+esc(slide.body)+'</p>':'')+
      slide.images.filter(path=>links.get(path)).map(path=>'<img alt="" loading="lazy" decoding="async" src="'+links.get(path)+'">').join('')+
      (slide.notes?'<details><summary>Speaker notes</summary><p>'+esc(slide.notes)+'</p></details>':'')+'</section></li>').join('')+'</ol>';
  }else if(ext==='csv'||ext==='tsv'){
    article.innerHTML=table(office.readCsv(new TextDecoder().decode(bytes.subarray(0,5000000)),ext==='tsv'?'\t':undefined));
  }else{
    const {sheets}=await office.readWorkbook(bytes);
    article.innerHTML=(sheets.length>1?'<div class="office-tabs" role="tablist">'+sheets.map((sheet,i)=>'<button type="button" role="tab" aria-selected="'+(i===0)+'" data-sheet="'+i+'">'+esc(sheet.name)+'</button>').join('')+'</div>':'')+
      sheets.map((sheet,i)=>'<div role="tabpanel" data-panel="'+i+'"'+(i?' hidden':'')+'>'+table(sheet.rows)+'</div>').join('');
    article.onclick=event=>{
      const tab=event.target.closest('[data-sheet]');
      if(!tab)return;
      for(const each of article.querySelectorAll('[data-sheet]'))each.setAttribute('aria-selected',String(each===tab));
      for(const panel of article.querySelectorAll('[data-panel]'))panel.hidden=panel.dataset.panel!==tab.dataset.sheet;
    };
  }
  return article;
}

export async function downloadFiles(rows,signal,progress){
  if(rows.length===1){
    const a=document.createElement('a');
    a.download=savedName(rows[0]);
    a.href=rows[0].url??fileUrl(rows[0].id);
    a.click();
    return;
  }
  if(rows.reduce((sum,row)=>sum+row.bytes,0)>100_000_000)throw new Error('Select up to 100 MB at a time for a ZIP download.');
  const {zipSync}=await import('../vendor/fflate.js');
  const files=Object.create(null);
  for(const [index,row] of rows.entries()){
    progress('Preparing '+(index+1)+' of '+rows.length+'…');
    files['Team Library/'+(row.url?(index+1)+'-'+row.name.replace(/[\\/:]/g,'-'):savedName(row))]=new Uint8Array(await (await read(row,signal)).arrayBuffer());
  }
  const a=document.createElement('a');
  a.download='ACS Team Library.zip';
  a.href=URL.createObjectURL(new Blob([zipSync(files,{level:0})],{type:'application/zip'}));
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
