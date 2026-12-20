import {esc} from '../ui.js';

// One name and one icon per file type, shared by the list, menus and editors.
export const kinds={document:['Document','Agendas, notes, letters'],spreadsheet:['Spreadsheet','Budgets, rosters, lists'],
  presentation:['Presentation','Slides to show a group'],form:['Form','Questions for staff to answer'],
  schedule:['Schedule','Retreats, trips, event days'],
  text:['Text file','Markdown, scripts, plain notes'],
  link:['Link','Opens a website when clicked']};
// Uploaded files that the text editor can open. Dotfiles such as .gitignore count too.
const textName=/(?:\.(?:txt|text|md|markdown|sh|bash|zsh|command|env|py|rb|js|mjs|cjs|ts|jsx|tsx|json|jsonl|ya?ml|toml|ini|conf|cfg|properties|csv|tsv|html?|css|xml|sql|log|srt|vtt|ics|tex|rst|bat|ps1|lua|go|rs|c|h|cpp|java|swift|php|diff|patch|gitignore|editorconfig)|^(?:Makefile|Dockerfile|README|LICENSE))$/i;
const uploads={pdf:['PDF',/\.pdf$/i],image:['Photo',/\.(?:png|jpe?g|gif|avif|webp|bmp|heic|svg)$/i],video:['Video',/\.(?:mp4|mov|webm|m4v)$/i],
  audio:['Audio',/\.(?:mp3|wav|m4a|aac|ogg|flac)$/i]};
export const typeOf=row=>row.bytes===null?'folder':row.kind==='shortcut'?'shortcut':kinds[row.kind]?row.kind:Object.keys(uploads).find(type=>uploads[type][1].test(row.name))||
  (!row.url&&row.bytes<=600000&&textName.test(row.name)?'text':'file');
// Files that open in an editor here.
export const opens=row=>Boolean(row&&kinds[typeOf(row)]&&row.kind!=='link');
// Text files download as themselves and links as shortcuts. Other ACS files download as an editable copy.
export const savedName=row=>row.name+(row.kind==='link'?'.url':!row.url&&kinds[row.kind]&&row.kind!=='text'?'.acs.json':'');
export const typeName=type=>type==='folder'?'Folder':type==='shortcut'?'Shortcut':kinds[type]?.[0]||uploads[type]?.[0]||'File';
export const typeFilters={'':'All types',folder:'Folders',document:'Documents',spreadsheet:'Spreadsheets',presentation:'Presentations',form:'Forms',schedule:'Schedules',text:'Text files',link:'Links',
  pdf:'PDFs',image:'Photos',video:'Videos',audio:'Audio',file:'Other files'};

const glyphs={
  document:'<path d="M7 8h10M7 12h10M7 16h6"/>',
  spreadsheet:'<path d="M6.5 7.5h11v9h-11zM6.5 12h11M12 7.5v9"/>',
  presentation:'<path d="M6.5 8h11v7h-11zM12 15v3"/>',
  form:'<path d="M7 8.5h.01M10.5 8.5H17M7 12h.01M10.5 12H17M7 15.5h.01M10.5 15.5H17"/>',
  schedule:'<path d="M6.5 7h11v10.5h-11zM12 7v10.5"/><path d="M9.2 9.8v3M14.8 12v3"/>',
  text:'<path d="m7 9 3 3-3 3M12 15.5h5"/>',
  shortcut:'<path d="M9 15l6-6M10 9h5v5"/>',
  link:'<path d="m10.2 13.8 3.6-3.6M11 8.6l1.3-1.3a3.1 3.1 0 0 1 4.4 4.4L15.4 13M13 15.4l-1.3 1.3a3.1 3.1 0 0 1-4.4-4.4L8.6 11"/>',
  image:'<circle cx="9" cy="9" r="1.2"/><path d="m6 17 4-4.5 2.5 2.5 2-2.5L18 17"/>',
  video:'<path d="m9.5 8 6 4-6 4z" fill="#fff"/>',
  audio:'<path d="M10 16V8l6-1.2V15"/><circle cx="8.6" cy="16" r="1.4"/><circle cx="14.6" cy="15" r="1.4"/>',
  file:'<path d="M8 8h8M8 12h4"/>'
};
export function typeIcon(type){
  if(type==='folder')return '<svg class="file-icon" data-type="folder" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2 6.5A2.5 2.5 0 0 1 4.5 4h4.6l2.2 2.4h8.2A2.5 2.5 0 0 1 22 8.9v8.6a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5z"/></svg>';
  const inner=type==='pdf'?'<text x="12" y="14.6" text-anchor="middle" font-size="7" font-weight="800" font-family="system-ui,sans-serif" fill="#fff">PDF</text>':
    `<g fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${glyphs[type]||glyphs.file}</g>`;
  return `<svg class="file-icon" data-type="${type}" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="2" width="18" height="20" rx="3" fill="currentColor"/>${inner}</svg>`;
}

const full=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const clock=new Intl.DateTimeFormat(undefined,{timeStyle:'short'});
const monthDay=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'});
const monthYear=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'});
export const validTime=value=>Number.isFinite(value)&&value>0&&value<=8.64e15;
export const fullTime=value=>validTime(value)?full.format(value):'Date unavailable';
export function shortTime(value,now=new Date()){
  if(!validTime(value))return 'Date unavailable';
  const date=new Date(value);
  return date.toDateString()===now.toDateString()?clock.format(date):(date.getFullYear()===now.getFullYear()?monthDay:monthYear).format(date);
}
export const size=n=>n<1000?n+' B':n<1e6?(n/1e3).toFixed(n<1e4?1:0)+' KB':n<1e9?(n/1e6).toFixed(1)+' MB':n<1e12?(n/1e9).toFixed(2)+' GB':(n/1e12).toFixed(n<1e13?2:1).replace(/\.?0+$/,'')+' TB';

// Names in a folder differ ignoring case, as the database compares them (COLLATE NOCASE).
const lowered=taken=>new Set([...taken].map(name=>name.toLowerCase()));
// "Untitled document", then "Untitled document 2". Names are unique per folder and type.
export function freeName(base,taken){
  const used=lowered(taken),dot=base.lastIndexOf('.');
  const stem=dot>0?base.slice(0,dot):base,extension=dot>0?base.slice(dot):'';
  for(let n=1;;n++){
    const suffix=n===1?'':' '+n;
    const name=stem.slice(0,180-suffix.length-extension.length)+suffix+extension;
    if(!used.has(name.toLowerCase()))return name;
  }
}
// "Report.pdf", then "Report (2).pdf": how uploads, imports and Keep both number a name already in use.
// `taken` is a Set of lowercase names (imports add to it as they go) or any list of names.
export function numberedName(name,taken){
  const used=taken instanceof Set?taken:lowered(taken);
  if(!used.has(name.toLowerCase()))return name;
  const dot=name.lastIndexOf('.'),[stem,ext]=dot>0&&!/\s/.test(name.slice(dot))?[name.slice(0,dot),name.slice(dot)]:[name,''];
  for(let i=2;;i++){
    const suffix=' ('+i+')',next=stem.slice(0,180-suffix.length-ext.length)+suffix+ext;
    if(!used.has(next.toLowerCase()))return next;
  }
}

// A popup menu at a button or pointer. Items: {label, note, icon, run, href, download, danger} or '-'.
let closeOpen;
export function openMenu(anchor,label,items,host=document.body){
  const point=anchor instanceof Element?null:anchor,button=point?point.opener:anchor;
  if(button&&button===closeOpen?.button)return closeOpen();
  closeOpen?.();
  const menu=document.createElement('div');
  menu.className='library-menu';
  menu.setAttribute('role','menu');
  menu.setAttribute('aria-label',label);
  menu.innerHTML=items.map((item,i)=>{
    if(item==='-')return '<hr>';
    const tag=item.href?'a':'button';
    return `<${tag} role="menuitem" tabindex="-1" data-item="${i}" ${item.href?`href="${esc(item.href)}" ${item.download?`download="${esc(item.download)}"`:''}`:'type="button"'} ${item.danger?'class="danger"':''}>${item.icon}<span>${esc(item.label)}${item.note?'<small>'+esc(item.note)+'</small>':''}</span></${tag}>`;
  }).join('');
  host.append(menu);
  if(menu.showPopover){menu.popover='manual';menu.showPopover();}
  const life=new AbortController(),listen={signal:life.signal,capture:true};
  const close=(restore=false)=>{
    if(life.signal.aborted)return;
    life.abort();menu.remove();closeOpen=null;
    button?.setAttribute?.('aria-expanded','false');
    if(restore&&button?.isConnected)button.focus({preventScroll:true});
  };
  close.button=button;
  closeOpen=close;
  button?.setAttribute?.('aria-expanded','true');
  const rect=point?{left:point.x,right:point.x,top:point.y,bottom:point.y}:anchor.getBoundingClientRect();
  const {offsetWidth:width,offsetHeight:height}=menu,edge=8,view=document.documentElement;
  const left=rect.left+width+edge>view.clientWidth?rect.right-width:rect.left;
  const below=rect.bottom+4,above=rect.top-height-4;
  menu.style.left=Math.max(edge,Math.min(left,view.clientWidth-width-edge))+'px';
  menu.style.top=Math.max(edge,below+height+edge<=innerHeight||above<edge?Math.min(below,innerHeight-height-edge):above)+'px';
  const entries=[...menu.querySelectorAll('[role=menuitem]')];
  entries[0]?.focus({preventScroll:true});
  menu.addEventListener('click',event=>{
    const entry=event.target.closest('[data-item]');
    if(!entry)return;
    event.stopPropagation();
    close(true);
    items[entry.dataset.item].run?.();
  });
  menu.addEventListener('contextmenu',event=>event.preventDefault());
  document.addEventListener('keydown',event=>{
    const index=entries.indexOf(document.activeElement);
    const next={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:entries.length-1}[event.key];
    if(event.key==='Escape'||event.key==='Tab'){event.preventDefault();event.stopPropagation();close(true);}
    else if(next!==undefined){event.preventDefault();event.stopPropagation();entries.at(next%entries.length)?.focus({preventScroll:true});}
    else if(menu.contains(event.target)){
      event.stopPropagation();
      if(event.key.length===1&&event.key!==' '&&!event.ctrlKey&&!event.metaKey){
        const key=event.key.toLowerCase(),order=[...entries.slice(index+1),...entries.slice(0,index+1)];
        order.find(entry=>entry.textContent.toLowerCase().startsWith(key))?.focus({preventScroll:true});
      }
    }
  },listen);
  document.addEventListener('pointerdown',event=>{if(!menu.contains(event.target)&&!button?.contains?.(event.target))close();},listen);
  window.addEventListener('resize',()=>close(),listen);
  // A scroll that settled before the menu opened still reports once. Close only if the row moved.
  const started=button?.getBoundingClientRect?.().top;
  window.addEventListener('scroll',event=>{
    if(!menu.contains(event.target)&&Math.abs((button?.getBoundingClientRect?.().top??0)-(started??0))>2)close();
  },listen);
  window.addEventListener('hashchange',()=>close(),listen);
  return close;
}
