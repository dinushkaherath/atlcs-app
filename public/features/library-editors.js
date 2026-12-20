import {mountComments,cellName} from './library-comments.js';
import {loadEngine,openSheet,conditions,reorder,dragQuestions} from './library-studio.js';
import {editorPresence} from './library-presence.js';
import {mountSchedule} from './library-schedule.js';
import {mergeSchedule,scheduleRows} from '../schedule-calc.js';
import {kinds,openMenu,typeIcon} from './library-files.js';
import {difference} from './coord-documents.js';
import {apply,compose,transform} from '../vendor/ot-text.js';
import {api,staffDeviceAccount} from '../api.js';
import {confirmAction,esc,icon,iconButton,showDialog} from '../ui.js';
import {jsonRequest,protectDialog,protectInput} from './forms.js';
import {openPrintTab} from './library-print-tab.js';
import {download,formDialog} from './staff-ui.js';
import {csvRows} from '../csv.js';
import {rememberEdit} from './team-history.js';
import {cleanTitle,maxTabs,newTabId,setTabText,splitTabs,tabName,tabText,writeTabs} from '../document-tabs.js';

const glyphs={
  bold:'M7 4h6a4 4 0 0 1 0 8H7zm0 8h7a4 4 0 0 1 0 8H7z',
  italic:'M11 4h9M4 20h9M15 4 9 20',
  underline:'M7 4v7a5 5 0 0 0 10 0V4M5 20h14',
  color:'M6 16 12 4l6 12M8.3 12h7.4M4 20.5h16',
  highlight:'m9 15-3 3v2h4l2-2M9 12l7-8 4 4-8 7zM4 22h16',
  left:'M4 5h16M4 10h10M4 15h16M4 20h10',
  center:'M4 5h16M7 10h10M4 15h16M7 20h10',
  right:'M4 5h16M10 10h10M4 15h16M10 20h10',
  justify:'M4 5h16M4 10h16M4 15h16M4 20h16',
  clear:'M6 5h13M13 5l-3 10M4 20h9M16 16l5 5m0-5-5 5',
  pages:'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h7',
  zoomIn:'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5 21 21M7.5 10.5h6m-3-3v6',
  zoomOut:'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5 21 21M7.5 10.5h6',
  wrap:'M4 6h16M4 12h13a3 3 0 0 1 0 6h-4m2-2.5L12.5 18l2.5 2.5M4 18h4',
  vim:'m5 7 5 5-5 5M12.5 18H19',
  strike:'M17 7c-1-4-10-4-10 1 0 2 2 3 5 4s5 2 5 4c0 5-10 5-11 0M3 12h18',
  superscript:'M4 8l8 11m0-11L4 19M16 4h4l-4 5h4',
  resize:'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7',
  'wrap-left':'M3 5h8v8H3zM14 6h7M14 10h7M14 14h7M3 18h18',
  'wrap-right':'M13 5h8v8h-8zM3 6h7M3 10h7M3 14h7M3 18h18',
  free:'M12 3v18M3 12h18M12 3l-3 3m3-3 3 3M12 21l-3-3m3 3 3-3M3 12l3-3m-3 3 3 3M21 12l-3-3m3 3-3 3',
  front:'M3 5h18M3 19h18M3 12h3M18 12h3M8 8h8v8H8z',
  behind:'M8 8h8v8H8zM3 5h18M3 12h18M3 19h18',
  alt:'M4 7V5h16v2M12 5v14m-3 0h6',
  subscript:'M4 5l8 11m0-11L4 16M16 15h4l-4 5h4',
  bullet:'M4 6h1M4 12h1M4 18h1M9 6h11M9 12h11M9 18h11',
  ordered:'M3 5l2-1v5m-2 5q3-3 3 0l-3 5h4M10 6h11M10 12h11M10 18h11',
  quote:'M4 12h6v7H3v-7q0-6 6-7M15 12h6v7h-7v-7q0-6 6-7',
  table:'M3 4h18v16H3zM3 9h18M3 14h18M9 9v11M15 9v11',
  addRow:'M3 4h18v9H3zM3 9h18M12 16v6M9 19h6',
  addColumn:'M3 4h10v16H3zM8 4v16M16 12h6M19 9v6',
  link:'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L12 7m2 3a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7L12 17',
  slide:'M12 19H3V5h18v8M18 15v7m-3.5-3.5h7',
  presentation:'M2 4h20M4 4v12h16V4M12 16v4m-4 1 4-4 4 4M10 7l5 3-5 3z',
  shape:'M3 3h12v12H3zM15 9a6 6 0 1 1-6 6',
  text:'M4 5h16v3M4 8V5m8 0v14m-4 0h8',
  long:'M4 5h16M4 10h16M4 15h16M4 20h10',
  email:'M3 5h18v14H3zM3 6l9 7 9-7',
  choice:'M3 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0m0 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0M13 7h8m-8 10h8',
  save:'M4 3h12l5 5v13H3V3zM8 3v6h8V3M7 21v-8h10v8',
  print:'M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6zM17 11h.5',
  responses:'M4 20v-8m8 8V4m8 16V9',
  grip:'M9 5h.1m5.9 0h.1M9 12h.1m5.9 0h.1M9 19h.1m5.9 0h.1',
  contents:'M4 6h.01M8 6h12M6 12h.01M10 12h10M6 18h.01M10 18h10',
  footnote:'M4 6h11M4 11h11M4 16h7M18 4v6m-2-4 2-2',
  'page-setup':'M5 3h14v18H5zM8 6h8M8 18h8'
};
const symbols={'picture-size':'resize','picture-position':'wrap-left','picture-alt':'alt','picture-delete':'trash',prev:'back',earlier:'back',later:'next',up:'chevron-up',down:'chevron-down',media:'photo',view:'eye',
  fill:'checklist',find:'search',align:'left',date:'calendar',present:'play','reset-layout':'refresh',removeTable:'trash',retry:'refresh',more:'chevron-down',office:'download',
  list:'bullet','add-activity':'plus','zoom-in':'zoomIn','zoom-out':'zoomOut',select:'check',details:'settings'};
function symbol(key){
  const name=symbols[key]||key;
  return glyphs[name]?'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+(name==='grip'?3:1.85)+'" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+glyphs[name]+'"/></svg>':icon(name);
}
function tool(key,label,flags='',caption='',glyph=key){
  return `<button type="button" class="studio-action${key==='removeTable'||key==='picture-delete'?' danger':''}" data-command="${key}" title="${esc(label)}" aria-label="${esc(label)}" ${flags}>${symbol(glyph)}${caption?'<span>'+esc(caption)+'</span>':''}</button>`;
}
const group=(label,html)=>`<div class="studio-group" role="group" aria-label="${esc(label)}">${html}</div>`;
function documentTools(){
  return group('History',tool('undo','Undo')+tool('redo','Redo'))+
    // Shown while a picture is selected, first so phones see it without scrolling the toolbar.
    group('Picture',tool('picture-size','Picture size','aria-haspopup="menu" data-picture-tool hidden','Size')+
      tool('picture-position','Picture position and text wrap','aria-haspopup="menu" data-picture-tool hidden','Position')+
      tool('picture-alt','Alt text','data-picture-tool hidden','Alt text')+tool('picture-delete','Delete picture','data-picture-tool hidden'))+
    group('Style','<select data-style aria-label="Paragraph style" title="Paragraph style">'+options(styles,'0')+'</select>'+
      '<select data-look="font" aria-label="Font" title="Font"><option value="">Default font</option></select>'+
      '<select data-look="size" aria-label="Text size in points" title="Text size"><option value="">Size</option>'+sizes.map(size=>'<option>'+size+'</option>').join('')+'</select>')+
    group('Text style',tool('bold','Bold')+tool('italic','Italic')+tool('underline','Underline')+tool('strike','Strikethrough')+
      tool('superscript','Superscript (⌘.)')+tool('subscript','Subscript (⌘,)')+
      tool('color','Text color','aria-haspopup="menu"')+tool('highlight','Highlight','aria-haspopup="menu"')+tool('clear','Clear formatting'))+
    group('Paragraph',tool('align','Alignment','aria-haspopup="menu"')+tool('bullet','Bulleted list')+tool('ordered','Numbered list')+tool('quote','Block quote'))+
    group('Insert',tool('link','Add or edit link')+tool('table','Insert table')+tool('media','Insert photo or file')+
      tool('contents','Insert or update table of contents')+tool('footnote','Insert footnote (listed under Notes at the end)'))+
    group('Table',tool('addRow','Insert row below','data-table-tool hidden')+tool('addColumn','Insert column after','data-table-tool hidden')+
      tool('removeTable','Delete table','data-table-tool hidden'))+
    group('View',pagesTool()+tool('view','Preview','','Preview'));
}
const pagesTool=()=>tool('pages','Show pages','aria-pressed="'+view.pages+'"','Pages');
const markdownName=/\.(?:md|markdown)$/i;
function textTools(name){
  return group('History',tool('undo','Undo')+tool('redo','Redo'))+
    group('Text',tool('find','Find and replace','','Find')+tool('wrap','Wrap long lines','aria-pressed="'+view.wrap+'"','Wrap')+
      tool('vim','Vim keys','aria-pressed="'+view.vim+'"','Vim'))+
    (markdownName.test(name)?group('View',tool('view','Preview Markdown','','Preview')):'');
}
function scheduleTools(editable){
  const views=group('View',tool('calendar','Calendar','aria-pressed="false"','Calendar')+tool('list','List','aria-pressed="false"','List'))+
    group('Zoom',tool('zoom-out','Zoom out')+tool('zoom-in','Zoom in'));
  return !editable?views:group('History',tool('undo','Undo','disabled')+tool('redo','Redo','disabled'))+
    group('Activities',tool('add-activity','Add activity','','Add')+tool('select','Select several activities','aria-pressed="false"','Select'))+views+
    group('Schedule',tool('details','Dates, schedules and types','aria-pressed="false"','Options'));
}
const sizes=[8,9,10,11,12,14,16,18,20,24,28,32,36,48,60,72];
const swatches={
  color:{'':'Default','#5f6368':'Gray','#b3261e':'Red','#b25a00':'Orange','#1b6b3a':'Green','#1d5fb4':'Blue','#7241ac':'Purple'},
  highlight:{'':'None','#fff2a8':'Yellow','#c9f0d2':'Green','#cfe3ff':'Blue','#ffd3dc':'Pink','#e6dbff':'Purple','#e4e4e0':'Gray'}
};
const sides={left:'Left',center:'Center',right:'Right',justify:'Justify'};
const pictureSizes={25:'Small',50:'Medium',75:'Large',100:'Full width'};
const placements={left:'In line, left',center:'In line, centered',right:'In line, right','wrap-left':'Wrap text, picture on the left','wrap-right':'Wrap text, picture on the right',free:'Free placement (drag to move)',front:'In front of text (drag to move)',behind:'Behind text (drag to move)'};
// How this device shows files. Nothing here changes the file itself.
const view={pages:innerWidth>=900,wrap:true,vim:false,schedule:'calendar',zoom:1};
try{Object.assign(view,JSON.parse(localStorage.getItem('acs:library-view')));}catch{/* Use the defaults. */}
function setView(key,value){
  view[key]=value;
  try{localStorage.setItem('acs:library-view',JSON.stringify(view));}catch{/* Applies until the page closes. */}
}
const options=(choices,value)=>Object.entries(choices).map(([key,label])=>`<option value="${key}" ${value===key?'selected':''}>${label}</option>`).join('');
const typeOptions={text:'Short answer',long:'Paragraph',email:'Email',choice:'Multiple choice',date:'Date'};
const styles={0:'Normal text',1:'Title',2:'Heading',3:'Subheading'};
const themes={blue:'Midnight',paper:'Paper',forest:'Forest'};
// A structural edit is safe only if the other session left that array alone.
function mergeFields(base,local,remote){
  if(JSON.stringify(base)===JSON.stringify(local))return remote;
  if(JSON.stringify(base)===JSON.stringify(remote)||JSON.stringify(remote)===JSON.stringify(local))return local;
  if(base===undefined&&local&&remote&&typeof local==='object'&&typeof remote==='object'&&!Array.isArray(local)&&!Array.isArray(remote))base={};
  if(!base||typeof base!=='object'||!local||!remote)return null;
  if(Array.isArray(base)&&(local.length!==base.length||remote.length!==base.length))return null;
  const result=Array.isArray(base)?[]:{};
  for(const key of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])){
    const value=mergeFields(base[key],local[key],remote[key]);
    if(value===undefined)continue;
    if(value===null&&local[key]!==null&&remote[key]!==null)return null;
    result[key]=value;
  }
  return result;
}
const imageLine=/^!\[([^\]]*)\]\(acs:([a-f0-9-]{36})\)$/;
function asset(line){
  const match=line.match(imageLine);
  if(match)return '<img loading="lazy" alt="'+esc(match[1])+'" src="/api/staff/library/'+match[2]+'">';
  const link=line.match(/^\[([^\]]*)\]\(acs:(\/api\/(?:staff\/library|media\/content|media-documents)\/[a-zA-Z0-9._/-]+)\)$/);
  if(link&&!link[2].includes('..'))return '<a target="_blank" rel="noopener" href="'+esc(link[2])+'">'+esc(link[1])+'</a>';
  return '';
}
// A pasted or dropped picture becomes a Library file next to the document.
// Google Docs pictures cannot be read from the browser, so the Worker fetches those.
const pictureKinds={'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp'};
async function copyPicture(src,parent,signal,owner){
  let blob=null;
  if(/^(?:blob|data):/.test(src))blob=await (await fetch(src)).blob();
  else if(/^https?:/i.test(src)){
    try{
      const response=await fetch(src,{credentials:'omit',signal});
      if(response.ok&&pictureKinds[response.headers.get('content-type')?.split(';')[0]])blob=await response.blob();
    }catch{/* Try the Worker. */}
  }
  if(!blob){
    if(!/^https:\/\/[^/?#]*\.googleusercontent\.com\//i.test(src))throw new Error('This picture cannot be copied.');
    const result=await api('staff/library',{...jsonRequest('POST',{picture:src,parent,attach:owner}),signal});
    return {id:result.id,name:'Pasted picture'};
  }
  if(!pictureKinds[blob.type])throw new Error('Use a JPEG, PNG, GIF or WebP picture.');
  if(blob.type==='image/webp'){
    // Word copies cannot hold WebP, so it is saved as JPEG like Insert photo does.
    const {thumbnailData}=await import('./image-upload.js');
    blob=await (await fetch(await thumbnailData(new File([blob],'picture.webp',{type:blob.type}),1600))).blob();
  }
  if(blob.size>25_000_000)throw new Error('Pictures must be at most 25 MB.');
  const upload=new FormData();
  upload.set('file',blob,'Pasted picture '+crypto.randomUUID().slice(0,8)+'.'+pictureKinds[blob.type]);
  if(parent)upload.set('parent',parent);
  if(owner)upload.set('attach',owner);
  const result=await api('staff/library',{method:'POST',body:upload,signal});
  return {id:result.id,name:'Pasted picture'};
}
async function insertMedia(host,parent,field,signal,rich){
  const start=field.selectionStart,end=field.selectionEnd;
  const data=await api('staff/library',{signal});
  if(!field.isConnected)return;
  const files=[...data.items.filter(item=>!item.trashed_at&&item.bytes&&!item.kind),...(data.storage?.files??[])];
  const choices=files.map((item,i)=>'<option value="'+i+'">'+esc(item.name)+'</option>').join('');
  formDialog(host,'Insert from Team Library',
    '<label class="field">File or media recording<select name="item"><option value="">Choose a file</option>'+choices+'</select></label>'+
    '<label class="field">Or upload a photo<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>'+
    '<small>New photos are compressed and shared with staff in this folder. Existing items stay in their original location.</small>',
    async form=>{
      let item=files[form.get('item')];
      const photo=form.get('photo');
      if(photo?.size){
        const {thumbnailData}=await import('./image-upload.js');
        const dataUrl=await thumbnailData(photo,1600);
        const upload=new FormData(),name=photo.name.replace(/\.[^.]*$/,'')+'-'+crypto.randomUUID().slice(0,8)+'.jpg';
        upload.set('file',await (await fetch(dataUrl)).blob(),name);
        if(parent)upload.set('parent',parent);
        const result=await api('staff/library',{method:'POST',body:upload,signal});
        item={id:result.id,name};
      }
      if(!item)throw new Error('Select a file or photo.');
      if(!field.isConnected)throw new Error('Reopen the editor to insert this file.');
      const image=!item.url&&/\.(?:png|jpe?g|gif|webp)$/i.test(item.name);
      const target=image?item.id:item.url||'/api/staff/library/'+item.id;
      const token=(image?'!':'')+'['+item.name.replace(/[\[\]]/g,'')+'](acs:'+target+')';
      if(rich){rich.insert(token);return;}
      const insert=(start&&field.value[start-1]!=='\n'?'\n':'')+token+'\n';
      if(field.value.length+insert.length-(end-start)>field.maxLength)throw new Error('Make room for this link first.');
      field.setRangeText(insert,start,end,'end');
      field.dispatchEvent(new Event('input',{bubbles:true}));
    },{label:'Insert'});
}
const slideCard=slide=>`<article class="native-slide" data-theme="${esc(slide.theme)}"><h2>${esc(slide.title)}</h2><p>${slide.body.split('\n').map(line=>asset(line)||esc(line)).join('\n')}</p></article>`;
// A filmstrip slide uses the same 960 × 540 positions as the canvas.
function slideThumb(slide,i,current){
  const photo=slide.body.match(/^!\[.*?\]\(acs:([a-f0-9-]{36})\)$/m);
  const box=(id,x,y,w,h)=>{
    const b=slide.layout?.[id]??{x,y,w,h};
    return `style="left:${b.x/9.6}%;top:${b.y/5.4}%;width:${b.w/9.6}%;height:${b.h/5.4}%${id==='shape'?';background:'+esc(slide.accent||'#4f8bca'):''}"`;
  };
  return `<li><button type="button" data-slide="${i}" draggable="true" ${i===current?'aria-current="true"':''} aria-label="Slide ${i+1}${slide.title?' · '+esc(slide.title):''}"><small>${i+1}</small>
    <span class="slide-thumb" data-theme="${esc(slide.theme)}">${slide.layout?.shape?'<i '+box('shape')+'></i>':''}<b ${box('title',56,54,850,122)}>${esc(slide.title)}</b>
    <span ${box('body',56,190,photo?426:850,312)}>${esc(slide.body.replace(/^!\[.*?\]\(acs:[^)]+\)$/gm,'').trim())}</span>${photo?'<img alt="" loading="lazy" src="/api/staff/library/'+photo[1]+'" '+box('image',510,172,396,300)+'>':''}
    ${[...slide.body.matchAll(/^!\[.*?\]\(acs:([a-f0-9-]{36})\)$/gm)].slice(1,8).map((m,i)=>'<img alt="" loading="lazy" src="/api/staff/library/'+m[1]+'" '+box('image'+(i+2),Math.min(800,60+i*150),360,140,105)+'>').join('')}
    ${(slide.boxes??[]).map(b=>`<${b.type==='text'?'span':'i'} class="${b.type==='shape'&&b.shape==='ellipse'?'round':''}" style="left:${b.x/9.6}%;top:${b.y/5.4}%;width:${b.w/9.6}%;height:${b.h/5.4}%;${b.type==='shape'?'background:'+esc(b.color||'#4f8bca'):b.color?'color:'+esc(b.color):''}">${b.type==='text'?esc(b.text):''}</${b.type==='text'?'span':'i'}>`).join('')}</span></button></li>`;
}
// `manage` links an open file to its place in the Library. An earlier version has none.
export async function openEditor(host,row,signal,refresh,manage,{loaded,ready}={}){
  const path='staff/library/'+row.id,user=staffDeviceAccount();
  const file=await (loaded??api(path+(row.version?'?version='+row.version:'?edit=1'),{signal}));
  if(signal.aborted||staffDeviceAccount()!==user)return;
  const {kind,editable,name}=file;
  // Documents and text files are both one run of text, edited live.
  const prose=kind==='document'||kind==='text';
  const dialog=document.createElement('dialog');
  dialog.className='staff-dialog native-editor';
  dialog.setAttribute('aria-label',name);
  const officeName={document:'Word (.docx)',spreadsheet:'Excel · values (.xlsx)',presentation:'PowerPoint (.pptx)',schedule:'Excel (.xlsx)'}[kind];
  const item=(key,label,glyph)=>`<button type="button" class="studio-action" data-file="${key}">${icon(glyph)}<span>${label}</span></button>`;
  dialog.innerHTML=`<header class="studio-head">
    ${iconButton('back','Close editor',{attributes:'data-close'})}
    <span class="studio-kind" title="${kinds[kind][0]}">${typeIcon(kind)}</span>
    <div class="studio-title"><nav class="studio-path" aria-label="File location"></nav>
    <div class="studio-name"><h2 class="${manage&&editable?'sr-only':''}" title="${esc(name)}">${esc(name)}</h2>${manage&&editable?`<input data-title aria-label="File name" title="Rename" maxlength="180" autocomplete="off" value="${esc(name)}">`:''}
    <small role="status" aria-live="polite">${editable?'Saved automatically':esc(row.versionLabel||'View only')}</small></div></div>
    ${editable?tool('save','Save now','data-save hidden'):''}
    <div data-peers></div>
    ${['document','presentation','text','spreadsheet'].includes(kind)?iconButton('search','Find in file (⌘F)',{attributes:'data-find-open'}):''}
    ${row.version?'':`<button type="button" class="button outline studio-comments" data-comments aria-pressed="false" title="Comments">${icon('message')}<span>Comments</span><b class="studio-count" hidden></b></button>`}
    ${manage?`<button type="button" class="button outline studio-share" data-file="share">${icon('share')}<span>Share</span></button>`:''}
    <details class="studio-download"><summary aria-label="File menu" title="File menu"><span>File</span>${icon('chevron-down')}</summary>
      <div class="studio-menu" role="group" aria-label="File actions">
        ${manage?item('copy','Make a copy','copy')+(editable?item('move','Move to…','move'):'')+item('history','Version history','history')+'<hr>':''}
        <strong>Download</strong>
        ${officeName?tool('office',officeName,'',officeName):''}
        <button type="button" class="studio-action" data-export>${icon('download')}<span></span></button>
        ${kind==='document'?tool('print','Print or save PDF','','Print / PDF')+(editable?tool('page-setup','Header, footer and page numbers','','Header and footer'):''):''}
        ${kind==='schedule'?tool('print-calendar','Print calendar or save PDF','','Print calendar / PDF','print')+tool('print-list','Print list or save PDF','','Print list / PDF','print'):''}
      </div>
    </details>
    </header><div data-bar></div><div data-body></div>`;
  host.append(dialog);
  const find=s=>dialog.querySelector(s),body=find('[data-body]'),bar=find('[data-bar]'),status=find('[role=status]');
  let content=file.content,saved=JSON.stringify(content),saving=false,late=false,index=0,answers=[],responseRows=[],more=false,formOptions=null;
  let mode=editable?'edit':kind==='form'?'fill':kind==='presentation'?'present':'view';
  const key='acs:library-draft:'+user+'/'+row.id;
  let rich,book,canvas,formio,plan,range,look={},generation=0;
  // A document shows one tab at a time; the editor holds only that tab's text (see public/document-tabs.js).
  const tabbed=kind==='document',tabKey='acs:library-tab:'+row.id;
  let tab=(()=>{try{return sessionStorage.getItem(tabKey)??'';}catch{return '';}})(),richTab=tab;
  const tabs=()=>splitTabs(content.text);
  const tabIndex=()=>Math.max(0,tabs().findIndex(each=>each.id===tab));
  const shown=text=>tabbed?tabText(text,tab):text;
  function settleTab(){
    if(!tabbed)return;
    const list=tabs();
    if(!list.some(each=>each.id===tab))tab=list[0].id;
    try{sessionStorage.setItem(tabKey,tab);}catch{}
  }
  function teardown(){
    generation++;
    clearTimeout(paintTimer);
    rich?.destroy();book?.destroy();canvas?.destroy();formio?.destroy();plan?.destroy();
    rich=book=canvas=formio=plan=range=null;
  }
  // Header, footer and page numbers for a document.
  function pageSetup(){
    const page=content.page??{};
    formDialog(host,'Header, footer and page numbers',`<label class="field">Header<input name="header" maxlength="200" value="${esc(page.header??'')}" autocomplete="off"></label>
      <label class="field">Footer<input name="footer" maxlength="200" value="${esc(page.footer??'')}" autocomplete="off"></label>
      <label class="staff-check"><input type="checkbox" name="numbers" ${page.numbers===false?'':'checked'}> Page numbers</label>
      <small class="muted">Shown in Pages view, when printing (in browsers that support page margins) and in Word copies.</small>`,form=>{
      const next={...(form.get('header').trim()?{header:form.get('header').trim()}:{}),...(form.get('footer').trim()?{footer:form.get('footer').trim()}:{}),...(form.has('numbers')?{}:{numbers:false})};
      if(Object.keys(next).length)content.page=next;else delete content.page;
      rich?.setPage?.(content.page);
      changed();
    },{label:'Apply'});
  }
  // Printing puts the header, footer and page numbers in the page margins.
  const printPage=()=>{
    const page=content.page??{},quote=value=>'"'+String(value).replace(/["\\\n]/g,' ')+'"';
    const style=document.createElement('style');
    style.textContent='@page{'+(page.header?'@top-center{content:'+quote(page.header)+';font:10pt Arial;color:#555}':'')+
      '@bottom-center{content:'+[page.footer?quote(page.footer+(page.numbers===false?'':'  ·  ')):'',page.numbers===false?'':'counter(page) " / " counter(pages)'].filter(Boolean).join(' ')+(page.footer||page.numbers!==false?'':'""')+';font:10pt Arial;color:#555}}';
    document.head.append(style);
    addEventListener('afterprint',()=>style.remove(),{once:true});
  };
  function flush(){
    const value=rich?.flush();
    // Typing belongs to the tab the editor was opened on; a tab someone else removed takes nothing.
    if(value!==undefined&&(!tabbed||tabs().some(each=>each.id===richTab)))content.text=tabbed?setTabText(content.text,richTab,value):value;
    const sheet=book?.flush();
    // A removed or renamed first sheet must not leave its old fields behind.
    if(sheet){delete content.sheets;delete content.sheet;Object.assign(content,sheet);}
  }
  function mountStudio(){
    const token=generation;
    const current=()=>token===generation&&dialog.isConnected;
    const failed=error=>{
      if(!current())return;
      status.textContent='Editor unavailable';
      body.classList.remove('book-open');
      body.innerHTML='<section class="studio-error"><strong>Could not load the editor</strong><p>'+esc(error.message)+'</p>'+tool('retry','Retry','','Try again')+'</section>';
    };
    const schedule=find('[data-plan]');
    if(schedule)plan=mountSchedule(schedule,{content,editable,changed,dialog,host,bar,view,setView,name:()=>file.name,say:message=>{status.textContent=message;}});
    const frame=find('[data-book]');
    if(frame)openSheet(frame,content,editable,()=>{
      if(!current())return;
      changed();frame.dispatchEvent(new Event('input',{bubbles:true}));
    },selection=>{
      if(!current())return;
      range=selection;frame.dispatchEvent(new Event('select',{bubbles:true}));
    },engine=>{
      if(!current())return;
      book=engine;presence?.();
      // The workbook focuses itself when it loads. A new file keeps its name selected unless someone used the grid.
      let usedGrid=false;
      frame.contentWindow.document.addEventListener('pointerdown',()=>{usedGrid=true;},{capture:true});
      dialog.addEventListener('keydown',event=>{if(event.key==='Tab')usedGrid=true;},{capture:true,signal});
      const keepTitle=()=>{
        if(current()&&manage?.fresh&&titleField&&!usedGrid&&document.activeElement===frame)selectTitle();
      };
      engine.ready.then(()=>{
        if(!current())return;
        find('.workbook-loading')?.remove();
        keepTitle();setTimeout(keepTitle,250);
      });
      frame.contentWindow.document.addEventListener('keydown',event=>{
        if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){
          event.preventDefault();find('[data-save]')?.click();
        }
        if((event.metaKey||event.ctrlKey)&&!event.shiftKey&&event.key.toLowerCase()==='f'){event.preventDefault();event.stopPropagation();openFind();}
      },{capture:true});
    },failed);
    const page=find('[data-rich]');
    if(page&&page.matches('.plain-page'))loadEngine('plain').then(engine=>{
      if(!current())return;
      page.textContent='';
      rich=engine.mount(page,content.text,file.name,editable,changed,view,{save:()=>void save(),close:()=>find('[data-close]').click()});
      rich.mark(file.revision);
      if(!manage?.fresh&&matchMedia('(pointer:fine)').matches)rich.focus();
      presence?.();
    }).catch(failed);
    else if(page)loadEngine('rich').then(engine=>{
      if(!current())return;
      page.textContent='';
      const fontPicker=bar.querySelector('[data-look=font]');
      if(fontPicker)for(const [name,family] of Object.entries(engine.fonts)){
        const option=new Option(name,name);option.style.fontFamily=family;fontPicker.append(option);
      }
      richTab=tab;
      rich=engine.mount(page,shown(content.text),editable&&mode==='edit',changed,(active,now)=>{
        if(!current())return;
        look=now;
        for(const [selector,value] of [['[data-style]',now.level],['[data-look=font]',now.font??''],['[data-look=size]',now.size??'']]){
          const picker=bar.querySelector(selector);
          if(!picker||document.activeElement===picker)continue;
          // A pasted size may not be on the list.
          if(![...picker.options].some(option=>option.value===String(value)))picker.add(new Option(value,value));
          picker.value=String(value);
        }
        const align=bar.querySelector('[data-command=align]');
        if(align&&align.dataset.side!==now.align){align.dataset.side=now.align;align.innerHTML=symbol(now.align);}
        for(const cmd of ['color','highlight'])bar.querySelector('[data-command='+cmd+']')?.style.setProperty('--swatch',now[cmd]??'transparent');
        for(const [cmd,pressed] of Object.entries(active)){
          const control=bar.querySelector('[data-command="'+cmd+'"]');
          if(control&&control.getAttribute('aria-pressed')!==String(pressed))control.setAttribute('aria-pressed',String(pressed));
        }
        for(const control of bar.querySelectorAll('[data-table-tool]'))control.hidden=!active.table;
        for(const control of bar.querySelectorAll('[data-picture-tool]'))control.hidden=!now.picture;
      },{paged:kind==='document'&&view.pages,moved:()=>presence?.(),copy:src=>copyPicture(src,row.parent,signal,row.id),page:content.page});
      rich.mark(file.revision);
      presence?.();
    }).catch(failed);
    const stage=find('[data-stage]');
    if(stage)loadEngine('deck').then(engine=>{
      if(!current())return;
      stage.replaceChildren();
      canvas=engine.mount(stage,content.slides[index],mode==='edit',changed);
    }).catch(failed);
    const form=find('[data-formio]');
    if(form)loadEngine('form').then(async engine=>{
      if(!current())return;
      const instance=await engine.mount(form,content.questions,values=>{if(current())answers=values;});
      if(!current())return instance.destroy();
      formio=instance;
      const send=find('[data-send-form]');
      if(send)send.disabled=false;
    }).catch(failed);
  }

  function moveQuestion(from,to){
    if(!reorder(content.questions,from,to)){status.textContent='Keep a conditional question after the question it depends on.';return;}
    changed();render();
  }
  function addQuestion(type,at=content.questions.length){
    if(content.questions.length>=60||!Object.hasOwn(typeOptions,type))return;
    for(const question of content.questions)if(question.when?.index>=at)question.when.index++;
    content.questions.splice(at,0,{title:'',type,options:'',required:false});
    changed();render();find('[data-question="'+at+'"] [data-field=title]').focus();
  }
  dragQuestions(body,moveQuestion,bar,addQuestion);
  let presence;
  const titleField=find('[data-title]');
  // Select the name without a text file's extension. Once it has been edited, only return the caret to it.
  function selectTitle(){
    titleField.focus();
    if(titleField.value===name)titleField.setSelectionRange(0,kind==='text'?name.lastIndexOf('.'):name.length);
  }
  function showPlace(){
    find('.studio-path').innerHTML=(manage?.place()??['Team Library']).map(part=>'<span>'+esc(part)+'</span>').join(icon('chevron'));
  }
  function showName(){
    const heading=find('h2');
    heading.textContent=heading.title=file.name;
    dialog.setAttribute('aria-label',file.name);
    if(titleField&&document.activeElement!==titleField)titleField.value=file.name;
  }
  // Commit waiting text first, so a rename or move never competes with autosave.
  async function settle(){
    await book?.finish();
    for(let i=0;i<20&&(saving||checking||pending);i++){
      if(pending&&!saving&&!checking)await save();
      if(saving||checking||pending)await new Promise(done=>setTimeout(done,100));
    }
    if(pending||blocked)throw new Error('Save your changes first.');
  }
  async function rename(){
    const next=titleField.value.trim();
    if(!next||next===file.name){titleField.value=file.name;return;}
    const before=status.textContent;
    titleField.readOnly=true;
    try{
      await settle();
      status.textContent='Renaming…';
      await manage.rename(next,file.revision);
      file.name=next;showName();rich?.rename?.(next);
      status.textContent='Renamed';
      void sync();
    }catch(error){status.textContent=error.message||before;}
    finally{titleField.readOnly=false;}
  }
  showPlace();
  if(titleField){
    titleField.onchange=()=>void rename();
    titleField.onkeydown=event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();titleField.value=file.name;titleField.blur();}
      if(event.key!=='Enter'||event.isComposing)return;
      event.preventDefault();titleField.blur();
      (find('[data-rich] [contenteditable=true],[data-field=title],[data-field=description]')??body).focus?.();
    };
  }
  dialog.addEventListener('click',async event=>{
    const control=event.target.closest('[data-file]'),action=control?.dataset.file;
    if(!action)return;
    if(action==='share')return manage.share(control);
    control.disabled=true;
    try{
      if(editable)await settle();
      if(action==='copy'){await manage.copy();status.textContent='Copy added to this folder';}
      else if(action==='history')await manage.history();
      else{
        const moving=await manage.move(file.revision);
        moving?.addEventListener('close',()=>{if(dialog.open){showPlace();void sync();}},{once:true});
      }
    }catch(error){status.textContent=error.message;}
    finally{control.disabled=false;}
  });
  bar.addEventListener('mousedown',event=>{
    if(rich&&event.target.closest('[data-command]'))event.preventDefault();
  });
  let restored=false,pending=false,composing=false,blocked=false,closing=false,draftTimer,saveTimer,paintTimer,checking=false,queued=false;
  const dirty=()=>pending;
  const guard=protectInput(dialog,{changed:()=>pending||answers.some(Boolean)});
  const clearDraft=()=>{try{sessionStorage.removeItem(key);}catch{}};
  const persist=()=>{
    if(!pending||staffDeviceAccount()!==user)return;
    try{flush();sessionStorage.setItem(key,JSON.stringify({revision:file.revision,content}));}
    catch{status.textContent='Unsaved changes · Temporary storage unavailable';}
  };
  function schedule(){
    if(composing||closing||blocked||restored||!pending||saving||!dialog.open)return;
    // Throttle rather than debounce so continuous typing also reaches collaborators.
    saveTimer??=setTimeout(()=>{saveTimer=null;void save();},prose?170:500);
  }
  function changed(){
    restored=false;late=saving;
    find('[data-save]').hidden=true;
    if(!pending&&!blocked)status.textContent='Saving…';
    pending=true;
    clearTimeout(draftTimer);
    draftTimer=setTimeout(persist,110);
    schedule();
  }
  const close=()=>dialog.close();
  protectDialog(dialog,{async discard(){
    closing=true;
    clearTimeout(saveTimer);saveTimer=null;
    try{
      await book?.finish();
      if(pending&&!blocked&&!restored)await save();
      return await guard.discard();
    }finally{closing=false;}
  }},{closeButton:find('[data-close]'),isSubmitting:()=>saving,onDiscard:()=>{pending=false;clearDraft();}});
  // Esc belongs to the text editor, where it ends a search or a Vim mode. The back arrow and :q close the file.
  const typingText=()=>rich?.plain&&body.contains(document.activeElement);
  body.addEventListener('keydown',event=>{if(event.key==='Escape'&&typingText())event.preventDefault();});
  dialog.addEventListener('cancel',event=>{if(typingText()){event.preventDefault();event.stopImmediatePropagation();}},{capture:true});
  signal.addEventListener('abort',close,{once:true});
  window.addEventListener('pagehide',persist);
  dialog.onclose=()=>{
    persist();teardown();clearTimeout(saveTimer);clearTimeout(draftTimer);clearTimeout(paintTimer);
    window.removeEventListener('pagehide',persist);
    signal.removeEventListener('abort',close);dialog.remove();
  };
  dialog.addEventListener('compositionstart',()=>{composing=true;});
  dialog.addEventListener('compositionend',()=>{composing=false;schedule();if(queued)void sync();});
  async function save(){
    if(saving||!editable||!pending||composing||blocked||!dialog.open)return;
    restored=false;find('[data-save]').hidden=true;
    try{flush();}catch(error){status.textContent=error.message;return;}
    // The editor's text at this moment is what the next revision will hold.
    const engine=rich,at=engine?.version?.();
    const snapshot=JSON.stringify(content);
    if(snapshot===saved){pending=false;clearDraft();status.textContent='Saved';return;}
    saving=true;late=false;
    find('[data-save]').disabled=true;
    try{
      const previous=JSON.parse(saved);
      const pageMoved=prose&&JSON.stringify(previous.page??null)!==JSON.stringify(content.page??null);
      // Unchanged text sends an empty change: the text operations refuse a lone skip.
      const textChange=(a,b)=>a===b?[]:difference(a,b);
      const update=prose?{op:textChange(previous.text,content.text),...(pageMoved?{page:content.page??null}:{})}:{content};
      const undo=prose?{op:textChange(content.text,previous.text),...(pageMoved?{page:previous.page??null}:{})}:{content:previous};
      const result=await api(path,jsonRequest('PATCH',{revision:file.revision,...update}));
      if(signal.aborted||staffDeviceAccount()!==user)return;
      rememberEdit(user,'Edited '+kinds[kind][0].toLowerCase()+' · '+file.name,'library/'+row.id,file,result,
        undo,prose?update:{content:JSON.parse(snapshot)},'PATCH',row.id);
      saved=snapshot;file.revision=result.revision;
      if(engine===rich)rich?.mark?.(result.revision,at);
      presence?.();
      flush();pending=saved!==JSON.stringify(content);
      if(pending)persist();
      else{clearDraft();status.textContent='Saved';}
      refresh(result);
    }catch(error){
      persist();status.textContent=error.message;
      if(error.status===409)queued=true;
      else if(!error.status||error.status>=500){
        clearTimeout(saveTimer);
        saveTimer=setTimeout(()=>{saveTimer=null;void save();},4000);
      }
      return;
    }finally{
      saving=false;find('[data-save]').disabled=false;
      if(queued)void sync();
    }
    schedule();
  }
  function conflict(message){
    blocked=true;presence?.();persist();
    if(editable){find('[data-save]').disabled=true;find('[data-save]').hidden=true;}
    status.textContent=message+(pending?' Export your changes before reopening.':' Reopen the file to continue.');
  }
  async function sync(){
    if(!dialog.open||blocked||signal.aborted)return;
    if(saving||checking||composing){queued=true;return;}
    checking=true;queued=false;
    const revision=file.revision;
    try{
      const latest=await api(path+'?edit=1&delta=1&since='+revision,{signal});
      if(!dialog.open||signal.aborted||staffDeviceAccount()!==user)return;
      if(file.revision!==revision||saving||composing){queued=true;return;}
      if(latest.revision<=revision)return;
      if(latest.editable!==editable)return conflict('Access changed.');
      if(book?.editing()||plan?.busy()){setTimeout(()=>void sync(),500);return;}
      flush();
      const base=JSON.parse(saved),incoming=latest.content??{...(base.page?{page:base.page}:{}),text:latest.ops.reduce((value,op)=>apply(value,op),base.text)};
      let next=incoming;
      if(answers.some(Boolean)){
        status.textContent='The form changed. Copy your answers before reopening.';
        return;
      }
      if(prose){
        const local=base.text===content.text?[]:difference(base.text,content.text);
        let remote=difference(base.text,incoming.text);
        if(pending&&incoming.text!==content.text){
          if(latest.ops?.length!==latest.revision-revision||latest.ops.some(op=>!op))return conflict('Too many changes to merge safely.');
          remote=latest.ops.reduce((a,b)=>compose(a,b),[]);
          if(apply(base.text,remote)!==incoming.text)return conflict('History changed.');
          remote=transform(remote,local,'left');
          next={...(incoming.page?{page:incoming.page}:{}),text:apply(content.text,remote)};
        }
        if(rich&&shown(content.text)!==shown(next.text))rich.update(shown(next.text));
        if(rich&&JSON.stringify(content.page??null)!==JSON.stringify(next.page??null))rich.setPage?.(next.page);
      }else if(pending){
        next=kind==='schedule'?mergeSchedule(base,content,incoming):mergeFields(base,content,incoming);
        if(!next)return conflict('The same field changed in another session.');
      }
      const updatedBook=book?.update(content,next);
      saved=JSON.stringify(incoming);content=next;file.revision=latest.revision;file.name=latest.name;
      rich?.mark?.(latest.revision);
      showName();showPlace();rich?.rename?.(file.name);
      pending=JSON.stringify(next)!==saved;
      if(pending){persist();schedule();}else clearDraft();
      plan?.update(content);
      if(tabbed){
        // Someone else may have added, renamed or removed tabs, including this one.
        const before=tab;settleTab();
        if(before!==tab&&mode==='edit'){render();presence?.();status.textContent=pending?'Merging changes…':'This tab was removed';return;}
        drawTabs();
      }
      if(!updatedBook&&!plan&&(!prose||mode!=='edit')){
        if(kind==='presentation')index=Math.min(index,content.slides.length-1);
        const top=body.scrollTop,left=body.scrollLeft,focused=document.activeElement;
        const controls=[...body.querySelectorAll('input,textarea,select')],slot=controls.indexOf(focused);
        const start=focused?.selectionStart,end=focused?.selectionEnd;
        render();
        const replacement=body.querySelectorAll('input,textarea,select')[slot];
        if(replacement){
          replacement.focus({preventScroll:true});
          if(start!=null)replacement.setSelectionRange(start,end);
        }
        body.scrollTop=top;body.scrollLeft=left;
      }
      presence?.();
      status.textContent=pending?'Merging changes…':'Saved';
    }catch(error){
      if(error.status===404)conflict('The file is unavailable.');
      else if(!signal.aborted)status.textContent='Waiting to reconnect';
    }finally{
      checking=false;
      if(queued&&!saving&&!composing)void sync();
    }
  }
  // An earlier version never changes.
  if(!row.version)host.addEventListener('library-change',onChange);
  dialog.addEventListener('close',()=>host.removeEventListener('library-change',onChange),{once:true});
  function onChange(event){
    if(mode==='responses'&&['responses','sync'].includes(event.detail)){
      void api(path+'?responses=1',{signal}).then(page=>{
        if(mode!=='responses'||!dialog.open)return;
        const seen=new Set(page.rows.map(r=>r.id));
        responseRows=page.rows.concat(responseRows.filter(r=>!seen.has(r.id)));
        if(page.settings)formOptions=page.settings;
        more=more||page.more&&responseRows.length===page.rows.length;
        const top=body.scrollTop;render();body.scrollTop=top;
      }).catch(()=>{});
    }
    if(event.detail!=='responses')void sync();
  }
  if(editable)find('[data-save]').onclick=async()=>{await book?.finish();await save();};
  function render(){
    teardown();
    let tools='',html='';
    dialog.classList.toggle('presenting',mode==='present');
    if(kind==='document'){
      if(editable&&mode==='edit'){
        tools=documentTools();
      }else tools=(editable?tool('edit','Edit document','','Edit'):'')+pagesTool();
      settleTab();
      html='<div class="doc-tabs" data-doc-tabs hidden></div><div class="native-page rich-page" data-rich>Opening document…</div>';
    }else if(kind==='text'){
      const preview=editable&&mode==='view';
      tools=!editable?'':preview?tool('edit','Edit text','','Edit'):textTools(file.name);
      html=preview?'<div class="native-page rich-page" data-rich>Opening preview…</div>':'<div class="plain-page" data-rich>Opening file…</div>';
    }else if(kind==='schedule'){
      tools=scheduleTools(editable);
      html='<div class="schedule" data-plan></div>';
    }else if(kind==='spreadsheet'){
      html='<div class="workbook-loading" role="status">Opening workbook…</div><iframe title="Workbook" data-book></iframe>';
      tools=group('Insert',tool('chart','Chart the selected cells','','Chart','responses')+
        tool('charts','Saved charts','','Charts'+(content.charts?.length?' ('+content.charts.length+')':''),'responses'));
    }else if(kind==='presentation'){
      const slide=content.slides[index];
      const steps=group('Navigate slides',tool('prev','Previous slide',index?'':'disabled')+
        '<strong class="slide-counter">'+(index+1)+' / '+content.slides.length+'</strong>'+
        tool('next','Next slide',index===content.slides.length-1?'disabled':''));
      if(editable&&mode==='edit'){
        tools=group('Insert',tool('slide','Add slide',content.slides.length>=100?'disabled':'','New slide')+
          tool('media','Insert photo or file','','Photo')+tool('text-box','Add text box',(slide.boxes?.length??0)>=20?'disabled':'','Text box','edit')+
          tool('add-shape','Add shape',(slide.boxes?.length??0)>=20?'disabled':'','Shape','shape')+tool('reset-layout','Reset layout'))+
          group('Slideshow',tool('present','Present','','Present'));
        html=`<div class="native-deck"><ol class="slide-strip" aria-label="Slides">${content.slides.map((each,i)=>slideThumb(each,i,index)).join('')}</ol>
          <div data-stage>${slideCard(slide)}</div><div class="stack slide-fields">
          <div class="slide-order"><strong>Slide ${index+1} of ${content.slides.length}</strong>${tool('earlier','Move slide earlier',index?'':'disabled','','up')}${tool('later','Move slide later',index===content.slides.length-1?'disabled':'','','down')}
          ${tool('duplicate-slide','Duplicate slide',content.slides.length>=100?'disabled':'','','copy')}${content.slides.length>1?iconButton('trash','Delete slide',{danger:true,attributes:'data-command="remove-slide"'}):''}</div>
          <label class="field">Title<input data-field="title" maxlength="200" value="${esc(slide.title)}"></label>
          <label class="field">Text<textarea data-field="body" maxlength="5000" rows="7">${esc(slide.body)}</textarea></label>
          <label class="field">Theme<select data-field="theme">${options(themes,slide.theme)}</select></label>
          ${slide.layout?.shape?'<label>Shape color <input type="color" data-field="accent" value="'+esc(slide.accent||'#4f8bca')+'"></label>':''}
          ${(slide.boxes??[]).map((box,b)=>`<fieldset class="slide-box" data-box="${b}"><legend>${box.type==='text'?'Text box':'Shape'} ${b+1}</legend>
            ${box.type==='text'?`<textarea data-field="text" maxlength="1000" rows="2" aria-label="Text">${esc(box.text)}</textarea>
              <label>Size <input type="number" data-field="size" min="10" max="120" value="${box.size||28}"></label>`:
              `<label>Shape <select data-field="shape">${options({rect:'Rectangle',ellipse:'Ellipse'},box.shape)}</select></label>`}
            <label>Color <input type="color" data-field="color" value="${esc(box.color||(box.type==='text'?'#ffffff':'#4f8bca'))}"></label>
            ${iconButton('trash','Delete this box',{danger:true,attributes:'data-command="remove-box"'})}</fieldset>`).join('')}
          <label class="field">Speaker notes<textarea data-field="notes" maxlength="5000" rows="3" placeholder="Only you see these while presenting">${esc(slide.notes??'')}</textarea></label>
          <small class="muted">Drag a box on the slide to move it. Double-click it to edit its text.</small>
          </div></div>`;
      }else{
        tools=steps+(editable?tool('edit','Edit slides','','Edit'):'');
        const pictures=(slide.body.match(/^!\[.*?\]\(acs:[a-f0-9-]{36}\)$/gm)??[]).length;
        html=(slide.layout||slide.boxes?.length||pictures>1?'<div data-stage></div>':slideCard(slide))+
          (slide.notes?`<details class="slide-notes" ${mode==='present'?'':'open'}><summary>Speaker notes</summary><p>${esc(slide.notes)}</p></details>`:'');
      }
    }else{
      if(editable)tools=group('Form views',(file.owner?['edit','fill','responses']:['edit','fill']).map((tab,i)=>{
        const label=['Questions','Fill out','Responses'][i];
        return tool(tab,label,mode===tab?'aria-pressed="true" disabled':'',label);
      }).join(''));
      if(mode==='edit'){
        tools+=group('Add a question','<small>Add question</small>'+Object.entries(typeOptions).map(([type,label])=>
          tool('question','Add '+label.toLowerCase(),'draggable="true" data-add-kind="'+type+'" '+(content.questions.length>=60?'disabled':''),type==='choice'?'Choice':label,type)).join(''));
        html=`<label class="field">Description<textarea data-field="description" maxlength="3000" rows="2">${esc(content.description)}</textarea></label>`+
          content.questions.map((q,i)=>`<section class="staff-section" data-question="${i}">
            <div class="staff-row staff-between"><strong data-grip draggable="true" title="Drag to reorder">${symbol('grip')} Question ${i+1}</strong><div class="staff-row">
            ${i?tool('up','Move question up'):''}${i<content.questions.length-1?tool('down','Move question down'):''}${content.questions.length>1?iconButton('trash','Delete question '+(i+1),{danger:true,attributes:'data-command="remove-question"'}):''}</div></div>
            ${conditions(content.questions,i)}
            <input data-field="title" aria-label="Question ${i+1}" placeholder="Ask a question" maxlength="300" value="${esc(q.title)}">
            <div class="staff-row"><select data-field="type" aria-label="Answer type">${options(typeOptions,q.type)}</select>
            <label><input type="checkbox" data-field="required" ${q.required?'checked':''}> Required</label></div>
            ${q.type==='choice'?`<label class="field">Options, one per line<textarea data-field="options" maxlength="3000">${esc(q.options)}</textarea></label>`:''}</section>`).join('')+
          tool('add-question','Add question',content.questions.length>=60?'disabled':'','Add question','plus');
      }else if(mode==='fill'){
        const ready=content.questions.every(q=>q.title.trim());
        html=!ready?'<p>This form is still being prepared.</p>':`<form class="stack"><p>${esc(content.description)}</p><div data-formio></div>${row.version?'':'<small>Responses are visible to the person who created this form and administrators.</small><button class="button primary" type="submit" disabled data-send-form>Submit response</button>'}</form>`;
      }else{
        // The owner chooses alerts and a spreadsheet that collects responses.
        const options=formOptions?`<div class="form-settings staff-row"><label class="staff-check"><input type="checkbox" data-form-notify ${formOptions.notify?'checked':''}> Notify me about each response</label>
          ${formOptions.sheet?`<a class="button outline" href="#team/coord/library/${esc(formOptions.sheet.id)}">${symbol('responses')}<span>Open ${esc(formOptions.sheet.name)}</span></a><button type="button" class="button outline" data-form-sheet="unlink">Unlink</button>`:
            '<button type="button" class="button outline" data-form-sheet="new">Collect responses in a spreadsheet</button>'}</div>`:'';
        html=options+responseRows.map(row=>`<section class="staff-section"><strong>${esc(new Date(row.submitted_at).toLocaleString())}</strong>
          ${row.answers.map(([question,answer])=>'<div><b>'+esc(question)+'</b><p>'+esc(answer||'—')+'</p></div>').join('')}</section>`).join('')||'<p>No responses yet.</p>';
        if(more)html+=tool('more','Load more','','Load more');
      }
    }
    find('[data-export] span').textContent={document:'Markdown (.md)',text:'Text file',spreadsheet:'CSV (.csv)',schedule:'CSV (.csv)',presentation:'Web slides (.html)',form:mode==='responses'?'Responses (.csv)':'Form (.json)'}[kind];
    bar.hidden=!tools;
    bar.innerHTML=tools;body.innerHTML=html;
    dialog.dataset.editor=kind;
    body.classList.toggle('book-open',!!find('[data-book],.plain-page,[data-plan]'));
    body.scrollTop=0;mountStudio();drawTabs();presence?.();
  }
  // The tab strip: every tab, the one open marked, and for editors a menu and an Add tab button.
  function drawTabs(){
    const strip=find('[data-doc-tabs]');
    if(!strip)return;
    const list=tabs(),current=tabIndex(),editing=editable&&mode==='edit'&&!row.version;
    strip.hidden=list.length<2&&!editing;
    if(strip.hidden)return;
    const focused=strip.contains(document.activeElement)?document.activeElement.dataset.tab:null;
    strip.innerHTML='<div role="tablist" aria-label="Tabs in this document">'+list.map((each,i)=>
      `<button type="button" role="tab" data-tab="${esc(each.id)}" aria-selected="${i===current}" tabindex="${i===current?0:-1}" title="${esc(tabName(each,i))}"><span>${esc(tabName(each,i))}</span></button>`).join('')+'</div>'+
      (editing?iconButton('ellipsis','Tab options',{attributes:'data-tab-menu aria-haspopup="menu" aria-expanded="false"'})+
        (list.length<maxTabs?iconButton('plus','Add tab',{attributes:'data-tab-add'}):''):'');
    strip.querySelector('[aria-selected=true]')?.scrollIntoView?.({block:'nearest',inline:'nearest'});
    if(focused!=null)strip.querySelector('[data-tab="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
  }
  // What a Word copy holds: the editor's document, or every tab when there are several.
  function wordTabs(){
    if(!tabbed||!rich)return rich?.json();
    flush();
    const list=tabs();
    if(list.length<2&&!list[0].id)return rich.json();
    return {tabs:list.map((each,i)=>({title:tabName(each,i),root:each.id===tab?rich.json():rich.parse(each.text)}))};
  }
  function openTab(id){
    if(id===tab)return;
    flush();tab=id;settleTab();
    render();
    find('[data-doc-tabs] [aria-selected=true]')?.focus({preventScroll:true});
  }
  // Tab changes are ordinary text changes, so they save, merge, undo and show in history like typing.
  function changeTabs(update,{open}={}){
    flush();
    const list=tabs();
    // The first tab needs its own marker before it moves or another takes its place.
    if(!list[0].id){
      const id=newTabId();
      if(tab==='')tab=id;
      list[0]={...list[0],id,title:'Tab 1'};
    }
    const next=update(list);
    if(!next)return;
    content.text=writeTabs(next);
    if(open!==undefined)tab=open;
    settleTab();changed();
    render();
  }
  function tabMenu(button){
    const list=tabs(),i=tabIndex(),current=list[i],label=tabName(current,i);
    openMenu(button,'Tab options',[
      {label:'Rename tab',icon:icon('edit'),run:()=>formDialog(host,'Rename tab',`<label class="field">Tab name<input name="title" maxlength="100" required value="${esc(label)}" autocomplete="off"></label>`,form=>{
        const title=cleanTitle(form.title??form.get?.('title'));
        if(!title)return;
        const id=current.id||newTabId(),wasFirst=!current.id;
        flush();
        const all=tabs();all[i]={...all[i],id,title};
        if(wasFirst&&tab==='')tab=id;
        content.text=writeTabs(all);settleTab();changed();render();
      },{label:'Rename'})},
      {label:'Duplicate tab',icon:icon('copy'),run:()=>changeTabs(all=>{
        if(all.length>=maxTabs)return null;
        const copy={id:newTabId(),title:cleanTitle(tabName(all[i],i)+' (copy)'),text:all[i].text};
        tab=copy.id;all.splice(i+1,0,copy);return all;
      },{})},
      ...(i>0?[{label:'Move left',icon:icon('back'),run:()=>changeTabs(all=>{[all[i-1],all[i]]=[all[i],all[i-1]];return all;})}]:[]),
      ...(i<list.length-1?[{label:'Move right',icon:icon('next'),run:()=>changeTabs(all=>{[all[i],all[i+1]]=[all[i+1],all[i]];return all;})}]:[]),
      ...(list.length>1?['-',{label:'Delete tab',icon:icon('trash'),danger:true,run:async()=>{
        if(!await confirmAction('Delete the tab “'+label+'” and everything in it? Version history keeps a copy.',{label:'Delete tab',danger:true}))return;
        changeTabs(all=>{
          const gone=all.findIndex(each=>each.id===tab);
          all.splice(gone,1);tab=all[Math.max(0,gone-1)].id;return all;
        });
      }}]:[]),
    ],dialog);
  }
  body.addEventListener('click',event=>{
    const strip=event.target.closest('[data-doc-tabs]');
    if(!strip)return;
    const pick=event.target.closest('[data-tab]');
    if(pick)return openTab(pick.dataset.tab);
    if(event.target.closest('[data-tab-add]'))return changeTabs(all=>{
      if(all.length>=maxTabs)return null;
      const id=newTabId(),at=all.findIndex(each=>each.id===tab)+1;
      let n=all.length+1;
      while(all.some((each,i)=>tabName(each,i)==='Tab '+n))n++;
      all.splice(at,0,{id,title:'Tab '+n,text:''});tab=id;return all;
    });
    const menu=event.target.closest('[data-tab-menu]');
    if(menu)tabMenu(menu);
  });
  body.addEventListener('keydown',event=>{
    const current=event.target.closest?.('[data-doc-tabs] [role=tab]');
    if(!current)return;
    const all=[...find('[data-doc-tabs]').querySelectorAll('[role=tab]')],at=all.indexOf(current);
    const next={ArrowRight:at+1,ArrowLeft:at-1,Home:0,End:all.length-1}[event.key];
    if(next===undefined)return;
    event.preventDefault();
    all.at(next%all.length)?.focus();
  });
  dialog.addEventListener('input',event=>{
    const field=event.target,{field:key}=field.dataset;
    if(field.matches('[data-title],[data-style],[data-look]'))return;
    if(field.closest('[data-formio]')){if(formio)answers=formio.values();return;}
    if(field.closest('[data-rich],[data-book],[data-plan]'))return;
    if(field.matches('[data-condition]')){
      const q=content.questions[field.closest('[data-question]').dataset.question];
      if(field.value){const [index,choice]=field.value.split(':').map(Number);q.when={index,choice};}
      else delete q.when;
      changed();return;
    }
    if(mode==='fill')return;
    if(!editable||mode!=='edit')return;
    if(key){
      const i=field.closest('[data-question]')?.dataset.question,b=field.closest('[data-box]')?.dataset.box;
      const slideItem=kind==='presentation'?content.slides[index]:null;
      const item=i!==undefined?content.questions[i]:b!==undefined?slideItem.boxes[b]:slideItem??content;
      item[key]=field.type==='checkbox'?field.checked:field.type==='number'?Math.min(120,Math.max(10,Math.round(Number(field.value)||28))):field.value;
      if(key==='notes'&&!item.notes)delete item.notes;
      if(kind==='presentation'){
        clearTimeout(paintTimer);
        paintTimer=setTimeout(()=>{
          if(!find('[data-stage]')||slideItem!==content.slides[index])return;
          canvas?.destroy();canvas=null;mountStudio();
          const thumb=find('[data-slide="'+index+'"]');
          if(thumb)thumb.parentElement.outerHTML=slideThumb(slideItem,index,index);
        },90);
      }
      if(key==='type'&&field.value!=='choice'&&content.questions.some(other=>other.when?.index===Number(i))){
        item.type=field.value='choice';status.textContent='Remove dependent conditions before changing this question type.';return;
      }
      if(key==='type'){const top=body.scrollTop;render();body.scrollTop=top;}
    }
    changed();
  });
  body.addEventListener('focusout',event=>{
    if(kind!=='form'||mode!=='edit'||!event.target.matches('[data-field=title],[data-field=options]'))return;
    for(const [i,question] of content.questions.entries()){
      const block=find('[data-question="'+i+'"]');
      if(!block)continue;
      const select=block.querySelector('[data-condition]'),markup=conditions(content.questions,i);
      if(select)select.parentElement.outerHTML=markup;
      else if(markup)block.querySelector('[data-field=title]').insertAdjacentHTML('beforebegin',markup);
    }
  });
  bar.addEventListener('change',event=>{
    const picker=event.target,{look:key}=picker.dataset;
    if(picker.matches('[data-style]'))rich?.style(Number(picker.value));
    else if(key)rich?.look({[key]:!picker.value?null:key==='size'?Number(picker.value):picker.value});
  });
  function goToSlide(next){
    try{flush();}catch(error){status.textContent=error.message;return;}
    index=next;render();find('[data-slide="'+index+'"]')?.focus({preventScroll:true});
  }
  async function formOption(change){
    try{
      formOptions=await api(path+'?form-settings=1',jsonRequest('PUT',{notify:formOptions.notify,...change}));
      status.textContent=change.sheet==='new'?'Responses now go to “'+formOptions.sheet.name+'” too.':change.sheet===null?'Spreadsheet unlinked. It keeps the responses it has.':formOptions.notify?'You will be notified about each response.':'Response alerts are off.';
    }catch(error){status.textContent=error.message;}
    if(mode==='responses'){const top=body.scrollTop;render();body.scrollTop=top;}
  }
  body.addEventListener('change',event=>{if(event.target.matches('[data-form-notify]'))void formOption({notify:event.target.checked});});
  body.addEventListener('click',event=>{
    const sheetChoice=event.target.closest('[data-form-sheet]');
    if(sheetChoice){void formOption({sheet:sheetChoice.dataset.formSheet==='new'?'new':null});return;}
    const thumb=event.target.closest('[data-slide]');
    if(thumb&&Number(thumb.dataset.slide)!==index)goToSlide(Number(thumb.dataset.slide));
  });
  body.addEventListener('dblclick',event=>{
    const part=event.target.closest('[data-stage]')&&canvas?.selected();
    if(part==='title'||part==='body')find('[data-field='+part+']')?.focus();
  });
  let draggedSlide=null;
  body.addEventListener('dragstart',event=>{
    const thumb=event.target.closest('[data-slide]');
    if(!thumb)return;
    draggedSlide=Number(thumb.dataset.slide);
    event.dataTransfer.setData('text/plain','Slide '+(draggedSlide+1));event.dataTransfer.effectAllowed='move';
  });
  body.addEventListener('dragover',event=>{if(draggedSlide!==null&&event.target.closest('[data-slide]'))event.preventDefault();});
  body.addEventListener('dragend',()=>{draggedSlide=null;});
  body.addEventListener('drop',event=>{
    const to=event.target.closest('[data-slide]'),from=draggedSlide;
    draggedSlide=null;
    if(from===null||!to)return;
    event.preventDefault();
    const target=Number(to.dataset.slide);
    if(target===from)return;
    content.slides.splice(target,0,...content.slides.splice(from,1));
    index=target;changed();render();
  });
  const menu=find('.studio-download');
  dialog.addEventListener('click',event=>{
    if(!event.target.closest('summary'))menu.open=false;
  });
  // Find inside the file. Documents and slides use this bar; text files open their own (CodeMirror), spreadsheets Univer's.
  const findBar=document.createElement('div');
  findBar.className='studio-find';findBar.hidden=true;findBar.setAttribute('role','search');
  findBar.innerHTML=`<input type="search" data-find-query aria-label="Find in this file" placeholder="Find in ${{presentation:'slides',spreadsheet:'sheets'}[kind]??'document'}" autocomplete="off" enterkeyhint="search">
    <span class="studio-find-count" aria-live="polite"></span>
    <button type="button" class="icon-button compact-action" data-find="previous" title="Previous match (Shift+Enter)" aria-label="Previous match">${icon('chevron-up')}</button>
    <button type="button" class="icon-button compact-action" data-find="next" title="Next match (Enter)" aria-label="Next match">${icon('chevron-down')}</button>
    <button type="button" class="icon-button compact-action" data-find="close" title="Close (Esc)" aria-label="Close find">${icon('x')}</button>
    ${editable?`<input data-find-with aria-label="Replace matches with" placeholder="Replace with" autocomplete="off">
    <button type="button" class="button outline" data-find="replace">Replace</button><button type="button" class="button outline" data-find="all">Replace all</button>`:''}`;
  bar.after(findBar);
  const findQuery=findBar.querySelector('[data-find-query]'),findCount=findBar.querySelector('.studio-find-count');
  let slidesFind=null,findTimer,lastFind=null;
  // Slides: matches in titles, text, text boxes and speaker notes, in slide order.
  function slideFinder(){
    let query='',matches=[],at=-1;
    const fields=slide=>[['title',slide.title??''],['body',slide.body??''],...(slide.boxes??[]).map((box,b)=>box.type==='text'?['box:'+b,box.text??'']:null).filter(Boolean),['notes',slide.notes??'']];
    const textOf=m=>fields(content.slides[m.slide]).find(([field])=>field===m.field)?.[1]??'';
    const collect=()=>{
      matches=[];
      const needle=query.toLowerCase();
      if(!needle)return;
      content.slides.forEach((slide,s)=>{for(const [field,text] of fields(slide)){
        const hay=text.toLowerCase();
        for(let i=hay.indexOf(needle);i>=0&&matches.length<2000;i=hay.indexOf(needle,i+needle.length))matches.push({slide:s,field,from:i,to:i+needle.length});
      }});
    };
    const report=()=>({count:matches.length,index:at,slide:matches[at]?.slide});
    const show=()=>{
      const m=matches[at];
      if(!m)return;
      if(index!==m.slide){index=m.slide;render();}
      const field=m.field.startsWith('box:')?find('[data-box="'+m.field.slice(4)+'"] [data-field=text]'):find('[data-field="'+m.field+'"]');
      dialog.querySelectorAll('.find-hit').forEach(each=>each.classList.remove('find-hit'));
      if(field){field.classList.add('find-hit');field.scrollIntoView({block:'nearest'});field.setSelectionRange?.(m.from,m.to);}
    };
    const go=i=>{if(!matches.length)return report();at=(i+matches.length)%matches.length;show();return report();};
    const put=(m,text)=>{
      const value=textOf(m),slide=content.slides[m.slide],next=value.slice(0,m.from)+text+value.slice(m.to);
      if(m.field.startsWith('box:'))slide.boxes[+m.field.slice(4)].text=next;else slide[m.field]=next;
    };
    return {
      find(value){query=value;collect();at=Math.max(0,matches.findIndex(m=>m.slide>=index));return matches.length?go(at):report();},
      next:()=>go(at+1),previous:()=>go(at-1),
      replace(text){const m=matches[at];if(!m)return report();put(m,text);changed();render();collect();return go(Math.min(at,matches.length-1));},
      replaceAll(text){const count=matches.length;for(const m of [...matches].reverse())put(m,text);if(count){changed();render();}collect();at=-1;return {...report(),replaced:count};},
      clear(){query='';matches=[];at=-1;dialog.querySelectorAll('.find-hit').forEach(each=>each.classList.remove('find-hit'));}
    };
  }
  const finding=()=>kind==='presentation'?(slidesFind??=slideFinder()):kind==='spreadsheet'?book?.finder:rich?.finder;
  const showCount=(result,done)=>{
    findCount.textContent=!findQuery.value?'':done!=null?done+' replaced':!result?.count?'No matches':
      (result.index+1)+' of '+result.count+(kind==='presentation'&&result.slide!=null?' · slide '+(result.slide+1):result.cell?' · '+result.cell:'');
  };
  const runFind=()=>{clearTimeout(findTimer);const target=finding();if(!target)return;lastFind=findQuery.value;showCount(target.find(lastFind));};
  function openFind(){
    // A text file's own editor has its search panel; its Markdown preview uses this bar like a document.
    if(kind==='text'&&!rich?.finder){rich?.command?.('find');return;}
    if(!['document','presentation','text','spreadsheet'].includes(kind))return;
    findBar.hidden=false;
    const picked=kind!=='presentation'?getSelection()?.toString()??'':'';
    if(picked&&picked.length<100&&!picked.includes('\n'))findQuery.value=picked;
    findQuery.focus();findQuery.select();
    if(findQuery.value)runFind();
  }
  function closeFind(){
    findBar.hidden=true;finding()?.clear();findCount.textContent='';lastFind=null;
    (find('[data-rich] [contenteditable]')??find('[data-find-open]'))?.focus();
  }
  find('[data-find-open]')?.addEventListener('click',()=>findBar.hidden?openFind():closeFind());
  findQuery.addEventListener('input',()=>{clearTimeout(findTimer);findTimer=setTimeout(runFind,150);});
  findBar.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeFind();return;}
    if(event.key==='Enter'&&event.target===findQuery){
      event.preventDefault();clearTimeout(findTimer);
      const target=finding();if(!target)return;
      // Typing that has not been searched yet is searched first, so Enter never acts on an older search.
      if(findQuery.value!==lastFind)runFind();else showCount(event.shiftKey?target.previous():target.next());
    }
    if(event.key==='Enter'&&event.target.matches('[data-find-with]')){event.preventDefault();findBar.querySelector('[data-find=replace]').click();}
  });
  findBar.addEventListener('click',event=>{
    const action=event.target.closest('[data-find]')?.dataset.find,target=finding();
    if(!action)return;
    if(action==='close'){closeFind();return;}
    if(!target)return;
    if(findQuery.value!==lastFind){runFind();if(action==='next'||action==='previous')return;}
    const text=findBar.querySelector('[data-find-with]')?.value??'';
    if(action==='next')showCount(target.next());
    else if(action==='previous')showCount(target.previous());
    else if(action==='replace')showCount(target.replace(text));
    else if(action==='all'){const result=target.replaceAll(text);showCount(result,result.replaced);}
  });
  dialog.addEventListener('keydown',event=>{
    const key=event.key;
    if(key==='Escape'&&menu.open){event.preventDefault();menu.open=false;menu.querySelector('summary').focus();return;}
    if((event.ctrlKey||event.metaKey)&&key.toLowerCase()==='s'){event.preventDefault();find('[data-save]')?.click();}
    if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&key.toLowerCase()==='f'&&['document','presentation','spreadsheet'].includes(kind)){event.preventDefault();openFind();}
    if(mode==='present'&&['ArrowLeft','ArrowRight'].includes(key)){
      event.preventDefault();find(key==='ArrowLeft'?'[data-command=prev]':'[data-command=next]').click();
    }
  });
  body.onsubmit=async event=>{
    event.preventDefault();
    if(row.version||saving||mode!=='fill'||!formio||!formio.validate())return;
    saving=true;body.inert=bar.inert=true;
    try{
      await api(path,jsonRequest('POST',{answers:formio.values(),revision:file.revision}));
      teardown();answers=[];body.innerHTML='<p>Response submitted.</p>';status.textContent='Saved';
    }catch(error){status.textContent=error.message;}
    finally{saving=false;body.inert=bar.inert=false;}
  };
  dialog.addEventListener('click',async event=>{
    const control=event.target.closest('[data-command]');
    if(!control||saving&&mode==='fill')return;
    const command=control.dataset.command;
    if(command==='link'&&rich){
      const current=rich.link();
      formDialog(host,current?'Edit link':'Add link','<label class="field">Web address<input name="href" type="url" inputmode="url" placeholder="https://" value="'+esc(current)+'" '+(current?'':'required')+' autofocus></label>'+
        (current?'<small class="muted">Clear the address to remove the link.</small>':''),form=>{
        const href=form.get('href').trim();
        if(href&&!/^(?:https?:|mailto:|acs:)/i.test(href))throw new Error('Use a web address that starts with https://');
        rich?.setLink(href);
      },{label:current?'Update':'Add link'});
      return;
    }
    if(command==='pages'||command==='wrap'||command==='vim'){
      setView(command,!view[command]);
      control.setAttribute('aria-pressed',String(view[command]));
      if(command==='pages')rich?.paged(view.pages);else rich?.[command](view[command]);
      return;
    }
    if(swatches[command]){
      openMenu(control,control.title,Object.entries(swatches[command]).map(([value,label])=>({label:label+((look[command]??'')===value?' ✓':''),
        icon:'<span class="swatch" style="background:'+(value||'transparent')+'"></span>',run:()=>rich?.look({[command]:value||null})})),dialog);
      return;
    }
    if(command==='align'){
      openMenu(control,'Alignment',Object.entries(sides).map(([value,label])=>({label:label+(look.align===value?' ✓':''),icon:symbol(value),run:()=>rich?.align(value)})),dialog);
      return;
    }
    if(command==='picture-size'&&look.picture){
      openMenu(control,'Picture size',Object.entries(pictureSizes).map(([width,label])=>({label:label+(look.picture.width===Number(width)?' ✓':''),
        run:()=>rich?.picture({width:Number(width)})})),dialog);
      return;
    }
    if(command==='picture-position'&&look.picture){
      const current=look.picture.position||'left';
      openMenu(control,'Picture position',Object.entries(placements).map(([value,label])=>({label:label+(current===value?' ✓':''),icon:symbol(value),
        run:()=>rich?.picture({position:value==='left'?null:value})})),dialog);
      return;
    }
    if(command==='picture-alt'&&look.picture){
      formDialog(host,'Alt text','<label class="field">Describe the picture for people who cannot see it<input name="alt" maxlength="300" value="'+esc(look.picture.alt||'')+'" autofocus></label>',
        form=>rich?.picture({alt:form.get('alt').trim()||null}),{label:'Save'});
      return;
    }
    if(command==='picture-delete')return rich?.removePicture();
    if(command==='clear')return rich?.clear();
    if(command==='contents'&&rich?.contents){if(!rich.contents())status.textContent='Add headings first. The table of contents lists them.';return;}
    if(command==='footnote'&&rich?.footnote){rich.footnote();return;}
    if(command==='page-setup'){pageSetup();return;}
    if((command==='chart'||command==='charts')&&book?.read){
      const label=()=>{const control=find('[data-command=charts] span');if(control)control.textContent='Charts'+(content.charts?.length?' ('+content.charts.length+')':'');};
      const options={book,content,editable:editable&&mode==='edit',name:file.name,changed:()=>{changed();label();},saved:label};
      try{
        const {chartDialog,chartsDialog}=await import('./library-chart.js');
        (command==='chart'?chartDialog:chartsDialog)(host,options);
      }catch(error){status.textContent=error.message;}
      return;
    }
    if(rich?.command(command)||plan?.command(command))return;
    if(command==='save')return;
    if(command==='retry'){status.textContent=editable?'Saved automatically':row.versionLabel||'View only';render();return;}
    if(prose&&!rich)return;
    if(kind==='spreadsheet'&&!book)return;
    // Print from a clean tab: browsers print an open editor window unreliably, and Home Screen apps ignore print.
    // The tab must open during the click or pop-up blockers stop it.
    if(command==='print'&&rich){
      let tab;
      try{tab=openPrintTab(file.name);}catch(error){status.textContent=error.message;return;}
      import('./library-export.js').then(({printDocument})=>printDocument(tab,file.name,find('[data-rich]'))).catch(error=>{
        status.textContent=error.message;tab.close();
      });
      return;
    }
    if(book)await book.finish();
    try{flush();}catch(error){status.textContent=error.message;return;}
    if(command==='media'||command==='office'||command==='print'){
      control.disabled=true;
      try{
        if(command==='media')await insertMedia(host,row.parent,find('textarea,[data-rich]'),signal,rich);
        else if(command==='print'){if(kind==='document')printPage();window.print();}
        else{
          const {officeCopy}=await import('./library-export.js');
          await officeCopy(plan?'spreadsheet':kind,file.name,structuredClone(content),plan?scheduleRows(content):book?(book.allValues?.()??book.values(content.rows.length,content.rows[0].length)):wordTabs());
        }
      }catch(error){status.textContent=error.message;}
      finally{control.disabled=false;}
      return;
    }
    if(mode==='fill'&&answers.some(Boolean)&&!await confirmAction('Discard your unfinished response?',{label:'Discard',danger:true}))return;
    answers=[];
    if(command==='responses'||command==='more'){
      try{
        const cursor=command==='more'?responseRows.at(-1)?.id:null;
        const page=await api(path+'?responses=1'+(cursor?'&before='+cursor:''),{signal});
        responseRows=cursor?responseRows.concat(page.rows):page.rows;more=page.more;mode='responses';
        if(page.settings)formOptions=page.settings;
      }catch(error){status.textContent=error.message;return;}
    }else if(['view','edit','fill','present'].includes(command)){
      if(command==='fill'&&dirty()){await save();if(dirty())return;}
      mode=command;
    }else if(command==='prev'||command==='next')index+=command==='prev'?-1:1;
    else{
      const i=Number(control.closest('[data-question]')?.dataset.question);
      const {slides,questions}=content;
      if(command.startsWith('remove-')&&!await confirmAction('Delete '+'this '+command.slice(7)+'?',{label:'Delete',danger:true}))return;
      switch(command){
        case 'shape':{
          const layout=slides[index].layout??={};
          if(layout.shape)delete layout.shape;else layout.shape={x:32,y:36,w:260,h:112};
          break;
        }
        case 'reset-layout':delete slides[index].layout;break;
        case 'text-box':case 'add-shape':{
          const list=slides[index].boxes??=[];
          if(list.length>=20)break;
          const id=Math.random().toString(36).slice(2,10),offset=(list.length%6)*24;
          list.push(command==='text-box'?{id,type:'text',x:80+offset,y:380+offset/2,w:420,h:90,text:'',size:28}:{id,type:'shape',shape:'rect',x:620+offset/2,y:60+offset,w:220,h:140,color:'#4f8bca'});
          break;
        }
        case 'remove-box':{
          const b=Number(control.closest('[data-box]')?.dataset.box);
          slides[index].boxes.splice(b,1);
          if(!slides[index].boxes.length)delete slides[index].boxes;
          break;
        }
        case 'duplicate-slide':slides.splice(index+1,0,structuredClone(slides[index]));index++;break;
        case 'slide':slides.splice(++index,0,{title:'',body:'',theme:slides[index-1].theme});break;
        case 'remove-slide':slides.splice(index,1);index=Math.min(index,slides.length-1);break;
        case 'earlier':case 'later':{
          const [slide]=slides.splice(index,1);index+=command==='earlier'?-1:1;slides.splice(index,0,slide);break;
        }
        case 'question':return addQuestion(control.dataset.addKind);
        case 'add-question':return addQuestion('text');
        case 'remove-question':
          if(questions.some(q=>q.when?.index===i)){status.textContent='Remove dependent conditions first.';return;}
          questions.splice(i,1);for(const q of questions)if(q.when?.index>i)q.when.index--;break;
        case 'up':return moveQuestion(i,i-1);
        case 'down':return moveQuestion(i,i+1);
        default:return;
      }
      changed();
    }
    render();
    if(command==='more')body.lastElementChild.scrollIntoView({block:'nearest'});
    // The clicked control was replaced. Keep keyboard focus in the editor, so arrow keys drive a slideshow.
    if(!dialog.contains(document.activeElement)||document.activeElement===dialog){
      body.tabIndex=-1;
      (mode==='present'?body:dialog.querySelector('[data-command="'+command+'"]:enabled')??body).focus({preventScroll:true});
    }
  });
  find('[data-export]').onclick=async()=>{
    try{await book?.finish();flush();}catch(error){status.textContent=error.message;return;}
    if(kind==='spreadsheet'&&!book)return;
    const name=file.name;
    if(kind==='document')download(name+'.md',content.text,'text/markdown');
    else if(kind==='text')download(name,content.text,'text/plain');
    else if(kind==='spreadsheet')download(name+'.csv',csvRows(book.values(content.rows.length,content.rows[0].length)));
    else if(kind==='schedule')download(name+'.csv',csvRows(scheduleRows(content)));
    else if(kind==='presentation')download(name+'.html','<!doctype html><meta charset="utf-8"><title>'+esc(name)+'</title><style>body{margin:0;font:3vw system-ui}article{box-sizing:border-box;padding:10vw;height:100vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;break-after:page}article[data-theme=blue]{background:#153251;color:white}article[data-theme=forest]{background:#164737;color:white}</style>'+content.slides.map(slideCard).join('').replaceAll('src="/api/','src="'+location.origin+'/api/').replaceAll('href="/api/','href="'+location.origin+'/api/'),'text/html');
    else if(mode==='responses'){
      if(more){status.textContent='Load all responses before exporting.';return;}
      download(name+'-responses.csv',csvRows([['Response','Submitted','Question','Answer'],...responseRows.flatMap(row=>row.answers.map(pair=>[row.id,new Date(row.submitted_at).toISOString(),...pair]))]));
    }
    else download(name+'.json',JSON.stringify(content,null,2),'application/json');
  };
  ready?.();
  render();showDialog(dialog);plan?.opened();
  // Comments sit beside the file. A quote in a document can be replaced when a suggestion is accepted.
  const commentButton=find('[data-comments]');
  const comments=commentButton&&mountComments(dialog,{path,signal,say:message=>{status.textContent=message;},
    text:()=>find('[data-rich]')??body,
    place(){
      if(kind==='spreadsheet'&&range){
        const start=cellName(range.start,52),end=cellName(range.end,52);
        return {cell:start===end?start:start+':'+end};
      }
      return kind==='presentation'?{slide:index}:{};
    },
    canEdit:{text:prose&&editable,
      replace(quote,replacement){
        if(!rich||blocked)return false;
        flush();
        const words=quote.trim().split(/\s+/).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
        const pattern=new RegExp(words.join('\\s+'));
        if(!pattern.test(content.text))return false;
        content.text=content.text.replace(pattern,()=>replacement);
        rich.update(shown(content.text));changed();
        return true;
      },
      go(anchor){if(kind==='presentation'&&Number.isInteger(anchor?.slide)&&anchor.slide<content.slides.length){index=anchor.slide;render();}}}});
  if(comments){
    commentButton.onclick=()=>commentButton.setAttribute('aria-pressed',String(comments.toggle()));
    comments.onCount(count=>{const badge=commentButton.querySelector('.studio-count');badge.hidden=!count;badge.textContent=count;commentButton.setAttribute('aria-pressed',String(comments.open()));});
    host.addEventListener('library-change',event=>{if(event.detail==='comments')comments.refresh();},{signal});
    if(new URLSearchParams(location.hash.split('?')[1]).has('comments'))commentButton.click();
  }
  if(manage?.fresh&&titleField)selectTitle();
  if(editable)presence=editorPresence(dialog,path,kind,user,signal,
    ()=>({edit:mode==='edit'&&!blocked,revision:file.revision,
      // Unsaved text belongs to the next revision, or the one after if it was typed during a save.
      ahead:prose&&pending?saving&&late?2:1:0,index:tabbed?tabIndex():index,rich:rich??plan?.presence,book,range}),
    slide=>{if(slide<content.slides.length&&index!==slide){index=slide;render();}});
  if(editable)status.textContent='Saved automatically';
  if(editable){
    let draft;
    try{draft=JSON.parse(sessionStorage.getItem(key));}catch{}
    if(draft?.content&&dialog.open){
      if(draft.revision!==file.revision){
        const warning=document.createElement('span');
        warning.textContent='An older draft conflicts with this version. ';
        status.before(warning);
        const link=document.createElement('button');link.textContent='Download draft';
        link.onclick=()=>download(name+'-draft.json',JSON.stringify(draft.content),'application/json');
        warning.append(link);
      }else if(await confirmAction('Restore your unsaved draft of “'+name+'”?',{label:'Restore draft'})){
        if(draft.revision!==file.revision)return download(name+'-draft.json',JSON.stringify(draft.content),'application/json');
        content=draft.content;render();restored=true;pending=true;find('[data-save]').hidden=false;status.textContent='Restored draft · Save or continue editing';
      }else clearDraft();
    }
  }
}
