import {api,readNotificationsAt} from '../api.js';
import {showDialog,bindSearchEnter,adminEditLink,addFieldClear,esc,heading,icon,linkButton,row,empty,iconButton,shareLinkButton} from '../ui.js';
import {announcementPages,announcementRoute,formatAnnouncementLink,mapAnnouncementLinks} from '../announcement-links.js';
import {errorIn} from './community-common.js';
import {protectDialog,protectInput} from './forms.js';

export const announcementBody=body=>mapAnnouncementLinks(body,esc,(label,route)=>
  '<a class="inline-link" href="'+esc(route)+'">'+esc(label)+'</a>');

export function showAnnouncementPopup(a,onDismiss) {
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog';
  dialog.setAttribute('aria-labelledby','announcement-popup-title');
  dialog.innerHTML='<div class="stack"><p class="muted">Announcement</p><h2 id="announcement-popup-title">'+esc(a.title)+'</h2>'+
    '<p class="announcement-text">'+announcementBody(a.body)+'</p>'+
    '<div class="form-actions"><button class="button primary" type="button" autofocus>Dismiss</button></div></div>';
  dialog.querySelector('button').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('click',event=>{if(event.target.closest('a[href]'))dialog.close();});
  dialog.addEventListener('close',()=>{dialog.remove();onDismiss();},{once:true});
  document.body.append(dialog);
  showDialog(dialog);
  readNotificationsAt('#announcements/'+a.id);
}

export function renderAnnouncements(view,id) {
  const back=id?linkButton('All announcements','#announcements','outline','back'):linkButton('Notifications','#notifications','outline','back');
  view.innerHTML='<div class="back">'+back+'</div>'+heading('Announcements')+'<div class="stack" data-announcements><p class="muted">Loading announcements…</p></div>';
  const slot=view.querySelector('[data-announcements]');
  api('announcements'+(id?'/'+encodeURIComponent(id):'')).then(data=>{
    if (!slot.isConnected) return;
    const date=when=>new Date(when).toLocaleDateString();
    if (id) {
      const a=data.announcement;
      readNotificationsAt('#announcements/'+a.id);
      slot.innerHTML='<article class="panel notification-panel"><div class="section-head"><h2>'+esc(a.title)+'</h2>'+
        '<div class="form-actions">'+adminEditLink('announcements','announcements/'+a.id,'Edit announcement')+
        shareLinkButton('#announcements/'+a.id,a.title,{label:'Share announcement link'})+'</div></div><p class="muted">'+esc(date(a.created))+'</p><p class="announcement-text">'+announcementBody(a.body)+'</p></article>';
    } else {
      slot.innerHTML=data.announcements.length?data.announcements.map(a=>row({title:a.title,copy:date(a.created),href:'#announcements/'+a.id,glyph:'trumpet',
        action:adminEditLink('announcements','announcements/'+a.id,'Edit announcement · '+a.title)})).join(''):empty('There are no announcements yet.');
    }
  }).catch(error=>errorIn(slot,error));
}

function pastedAnnouncementRoute(value) {
  const link=value.trim();
  if (link.startsWith('#')) return announcementRoute(link);
  try {
    const url=new URL(link,location.origin);
    if (url.origin===location.origin&&!url.username&&!url.password&&['/','/index.html'].includes(url.pathname)) {
      return announcementRoute(url.hash);
    }
  } catch {}
  return null;
}

export function bindAnnouncementLinks(editor) {
  const opener=editor.querySelector('[data-add-announcement-link]');
  const message=editor.elements.body;
  opener.addEventListener('click',()=>{
    if (message.disabled||!editor.isConnected) return;
    const {selectionStart:start,selectionEnd:end}=message;
    const dialog=document.createElement('dialog');
    dialog.className='action-dialog';
    dialog.setAttribute('aria-labelledby','announcement-link-title');
    dialog.innerHTML=`<form class="stack">
      <h2 id="announcement-link-title">Add an app link</h2>
      <label class="field">Link to<select name="kind" autofocus>
        <option value="events">Event</option><option value="recordings">Recording</option>
        <option value="collections">Series or collection</option><option value="announcements">Announcement</option>
        <option value="pages">App page</option><option value="paste">Paste an app link</option>
      </select></label>
      <label class="field">Find an item<input name="find" type="search" maxlength="150" autocomplete="off"></label>
      <label class="field">Destination<select name="destination" required></select></label>
      <label class="field" hidden>App link<input name="url" maxlength="500" required disabled placeholder="#events or a link copied from ACS"></label>
      <label class="field">Link text (optional)<input name="label" maxlength="250" placeholder="Use the item title"></label>
      <p class="muted" role="status"></p>
      <div class="form-actions">${iconButton('x','Cancel',{attributes:'data-close-link'})}
        <button class="button primary" type="submit">Insert link</button></div>
    </form>`;
    const form=dialog.querySelector('form');
    const {kind,find,destination,url,label}=form.elements;
    addFieldClear(find);
    const status=form.querySelector('[role=status]');
    label.value=message.value.slice(start,end).trim().replace(/\s+/g,' ').slice(0,250);
    const changes=protectInput(form,{snapshot:()=>[url.value,label.value]});
    const close=form.querySelector('[data-close-link]');
    protectDialog(dialog,changes,{closeButton:close});
    let matches=[],timer,controller;
    const catalog=new Map();
    function read(path) {
      if (!catalog.has(path)) catalog.set(path,api(path).catch(error=>{catalog.delete(path);throw error;}));
      return catalog.get(path);
    }
    async function itemsFor(category,query,signal) {
      if (category==='events') {
        const {events}=await api(query?'events?view=search&q='+encodeURIComponent(query):'events?view=upcoming',{signal});
        return events.map(({id,title,starts})=>({title,route:'#events/'+id,detail:new Date(starts).toLocaleDateString()}));
      }
      if (category==='pages') return announcementPages.map(([title,route])=>({title,route}));
      if (category==='announcements') {
        const {announcements}=await read('announcements');
        return announcements.map(({id,title})=>({title,route:'#announcements/'+id}));
      }
      const {items,curatedCollections=[]}=await read('media');
      if (category==='recordings') return items.map(({id,title,collection})=>({title,route:'#play/'+id,detail:collection}));
      const series=[...new Set(items.map(item=>item.collection).filter(Boolean))];
      return [
        ...curatedCollections.map(({id,title})=>({title,route:'#collections/'+id,detail:'Collection'})),
        ...series.map(title=>({title,route:'#series/'+encodeURIComponent(title),detail:'Series'}))
      ];
    }
    let searchWork;
    function update(delay=0) {
      clearTimeout(timer);
      controller?.abort();
      const request=controller=new AbortController();
      const category=kind.value,query=find.value.trim(),manual=category==='paste';
      find.disabled=find.closest('label').hidden=manual;
      destination.disabled=destination.closest('label').hidden=manual;
      url.disabled=url.closest('label').hidden=!manual;
      label.placeholder=manual?'Use the app link':'Use the item title';
      destination.replaceChildren();
      matches=[];
      status.textContent=manual?'':'Loading destinations…';
      // Empty destination cannot submit because it is required.
      if (manual) return;
      const run=async()=>{
        try {
          const items=await itemsFor(category,query,request.signal);
          if (request.signal.aborted) return;
          const term=query.toLowerCase();
          const available=items.filter(({title,detail,route})=>announcementRoute(route)&&
            (category==='events'||(title+' '+(detail??'')).toLowerCase().includes(term)));
          matches=available.slice(0,50);
          destination.replaceChildren(...matches.map(({title,route,detail})=>new Option(detail?title+' · '+detail:title,route)));
          status.textContent=!matches.length?'No matching items.':available.length>matches.length?'Search to narrow the first 50 results.':'';
        } catch(error) {
          if (!request.signal.aborted) status.textContent=error.message;
        }
      };
      if(delay)timer=setTimeout(()=>{searchWork=run();},delay);
      else searchWork=run();
    }
    kind.addEventListener('change',()=>{
      find.value='';
      find.dispatchEvent(new Event('input',{bubbles:true}));
    });
    find.addEventListener('input',()=>update(200));
    bindSearchEnter(find,()=>destination.options.length?destination:null,async()=>{if(!destination.options.length){update();await searchWork;}},select=>{select.selectedIndex=0;select.focus();});
    form.addEventListener('submit',event=>{
      event.preventDefault();
      const item=matches.find(candidate=>candidate.route===destination.value);
      const route=kind.value==='paste'?pastedAnnouncementRoute(url.value):item?.route;
      if (!route) {status.textContent='Enter a link to an ACS app page or item.';return;}
      const text=label.value.trim()||item?.title||route;
      const markup=formatAnnouncementLink(text,route);
      if (message.value.length-(end-start)+markup.length>message.maxLength) {
        status.textContent='Shorten the message or link text to fit the announcement.';
        return;
      }
      message.setRangeText(markup,start,end,'end');
      message.dispatchEvent(new Event('input',{bubbles:true}));
      changes.saved();
      dialog.close();
      message.focus();
    });
    const panel=editor.closest('#view > div');
    const hide=()=>dialog.close();
    panel?.addEventListener('panelhide',hide,{once:true});
    dialog.addEventListener('close',()=>{
      clearTimeout(timer);
      controller?.abort();
      panel?.removeEventListener('panelhide',hide);
      dialog.remove();
    },{once:true});
    editor.after(dialog);
    showDialog(dialog);
    update();
  });
}
