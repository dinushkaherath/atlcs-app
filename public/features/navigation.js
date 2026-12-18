import {api} from '../api.js';
import {teamHref} from '../team-routes.js';
import {icon,esc} from '../ui.js';
const primaryPages=[
  ['home','Home','home'],['media','Hear','headphones'],['bible','Read','book'],['songs','Sing','music'],['more','More','ellipsis']
];
const staffPages=[
  ['today','Today','clock'],['list','Lists','checklist'],
  ['coor','Coord','folder'],['calendar','Sheet','calendar']
];
const listPages=[
  ['todo','To do','checklist','T'],['students','Students','users','S'],['events','Events','calendar','E']
];
let todoCounts={mine:0,others:0};
function todoBadges(includeOthers=false){
  const badge=(count,kind,who)=>count?`<span class="staff-todo-badge ${kind}" title="${count} ${who} due within 24 hours or overdue"><span class="sr-only">${who}: </span>${count}</span>`:'';
  return badge(todoCounts.mine,'mine','assigned to you')+(includeOthers?badge(todoCounts.others,'others','assigned to others'):'');
}
function staffListLinks(){
  return listPages.map(([id,label,glyph,key])=>
    `<a class="button outline" aria-keyshortcuts="${key}" title="${label} (${key})" href="#team/${id}">${icon(glyph)}${label}</a>`).join('');
}
export const pages=[
  ...primaryPages,['library','My Library','heart'],['downloads','Downloads','folder'],['all-media','All media','headphones'],['ebooks','Free ebooks','book'],['groups','Small Groups','users'],['messages','Messages','message'],['chat-attachments','Chat attachments','folder'],['files','Shared files','folder'],
  ['gallery','Gallery','photo'],['albums','Shared albums','photo'],['asset-upload','Contribute media','plus'],['admin-messages','Message admins','message'],['feedback','Send feedback','edit'],['events','Events','calendar'],['settings','Appearance','profile'],['glimmers','Glimmers','video'],['history','Play History','history'],['notifications','Notifications','bell'],['announcements','Announcements','trumpet'],['profile','Profile','profile']
];
const sectionTabs=new Map([
  ['ebooks','bible'],['staff','staff'],
  ...['all-media','play','series','collection','collections','history','downloads'].map(page=>[page,'media']),
  ...['library','files','groups','group','new-group','invite','messages','direct-message','chat-attachments','gallery','albums','asset-upload','giving','shop','finance','events','announcements','notifications','admin-messages','feedback','glimmers','new-glimmer','glimmer-archive'].map(page=>[page,'more'])
]);
export function primaryTab(page) {
  return sectionTabs.get(page)??primaryPages.find(([id])=>id===page)?.[0];
}

export function navigation(target,staffAccess=false) {
  const nav=document.querySelector(target);
  nav.innerHTML=primaryPages.map(([id,name,glyph],index)=>'<a class="nav-item" aria-keyshortcuts="'+(index+1)+'" data-tab="'+id+'" href="#'+id+'">'+icon(glyph)+esc(name)+'</a>').join('');
  const sing=nav.querySelector('[data-tab=songs]');
  const coveredTabs=[...nav.querySelectorAll('[data-tab]:not([data-tab=home])')];
  const overlay=document.createElement('div');
  overlay.id='staff-footer-menu';
  overlay.className='staff-footer-menu';
  overlay.setAttribute('role','group');
  overlay.setAttribute('aria-label','Team portal');
  overlay.inert=true;
  const links=document.createElement('div');
  links.className='staff-footer-links';
  overlay.append(links);
  links.innerHTML=staffPages.map(([id,name,glyph],index)=>
    '<a class="nav-item" aria-keyshortcuts="'+(index+2)+'" data-staff-page="'+id+'" href="'+teamHref(id)+'">'+icon(glyph)+name+'</a>').join('');
  function subsectionBar(label,markup){
    const bar=document.createElement('nav');
    bar.className='staff-list-tabs';
    bar.setAttribute('aria-label',label);
    bar.inert=true;
    bar.innerHTML='<div class="staff-subsection-clip"><div class="staff-subsection-links">'+markup+'</div></div>';
    nav.before(bar);
    return bar;
  }
  const todayTabs=subsectionBar('Today','<a class="button outline" aria-keyshortcuts="M" title="My day (M)" href="#team/today">'+icon('profile')+'My day</a>'+
    '<a class="button outline" aria-keyshortcuts="T" title="Team’s day (T)" href="#team/today/team">'+icon('users')+'Team’s day</a>');
  const listTabs=subsectionBar('Lists',staffListLinks());
  const coordTabs=subsectionBar('Coordination',[
    ['','checklist','Planning','P'],['/calendar','calendar','Calendar','C'],['/library','folder','Library','F']
  ].map(([path,glyph,label,key])=>`<a class="button outline" aria-keyshortcuts="${key}" title="${label} (${key})" href="#team/coord${path}">${icon(glyph)}${label}</a>`).join(''));
  let active,team,expanded=false;
  function setExpanded(value){
    expanded=value;
    overlay.inert=!value;
    overlay.setAttribute('aria-hidden',String(!value));
    nav.classList.toggle('staff-menu-open',value);
    for(const link of coveredTabs){
      link.inert=value;
      if(value)link.setAttribute('aria-hidden','true');
      else link.removeAttribute('aria-hidden');
    }
    if(team){
      const label=value?'':'Team';
      if(team.dataset.expanded!==String(value)){
        team.dataset.expanded=String(value);
        team.innerHTML=icon(value?'next':'users')+label;
      }
      if(active==='staff'){
        team.setAttribute('aria-expanded',String(value));
        team.setAttribute('aria-label',value?'Close Team menu':'Open Team menu');
      }else team.removeAttribute('aria-label');
      paintBadges();
    }
  }
  function select(tab,part=""){
    const [section,subsection]=part.split("/");
    const entering=active!=='staff'&&tab==='staff';
    active=tab;
    const inLists=Boolean(team)&&tab==='staff'&&['list','students','events','todo'].includes(section);
    const inToday=Boolean(team)&&tab==='staff'&&(!section||section==='today');
    coordTabs.inert=!(team&&tab==='staff'&&section==='coor');
    if(!coordTabs.inert){
      const href='#team/coord'+(['calendar','library'].includes(subsection)?'/'+subsection:'');
      for(const link of coordTabs.querySelectorAll('a')){
        if(link.getAttribute('href')===href)link.setAttribute('aria-current','page');
        else link.removeAttribute('aria-current');
      }
    }
    listTabs.inert=!inLists;
    todayTabs.inert=!inToday;
    if(inLists||inToday){
      const href=inToday?'#team/today'+(subsection==='team'?'/team':''):'#team/'+(section==='list'?'todo':section);
      for(const link of (inToday?todayTabs:listTabs).querySelectorAll('a')){
        if(link.getAttribute('href')===href)link.setAttribute('aria-current','page');
        else link.removeAttribute('aria-current');
      }
    }
    for(const link of nav.querySelectorAll('[data-tab]')){
      if(link.dataset.tab===tab)link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    if(tab==='staff'&&team){
      team.setAttribute('role','button');
      setExpanded(entering||expanded);
      for(const link of links.children){
        if(link.dataset.staffPage===(section==='team'?'calendar':['students','events','todo'].includes(section)?'list':section||'today'))link.setAttribute('aria-current','page');
        else link.removeAttribute('aria-current');
      }
    }else{
      setExpanded(false);
      team?.removeAttribute('role');
      team?.removeAttribute('aria-expanded');
    }
  }
  let badgeTimer,refreshId=0;
  function paintBadges(){
    if(!team)return;
    const lists=links.querySelector('[data-staff-page="list"]');
    const todo=listTabs.querySelector('a[href="#team/todo"]');
    const target=listTabs.inert?(expanded?lists:team):todo;
    for(const link of [team,lists,todo]){
      link?.querySelectorAll('.staff-todo-badge').forEach(node=>node.remove());
    }
    target.insertAdjacentHTML('beforeend',todoBadges(target===todo));
    if(target===team&&team.hasAttribute('aria-label')&&todoCounts.mine){
      team.setAttribute('aria-description',`${todoCounts.mine} assigned to you due within 24 hours or overdue`);
    }else team.removeAttribute('aria-description');
  }
  async function refreshBadges(){
    if(!team||document.hidden||!navigator.onLine)return;
    const request=++refreshId;
    try{
      const counts=await api('staff/todos/badges');
      if(request!==refreshId||!team)return;
      todoCounts=counts;
      paintBadges();
    }catch{/* Retry when the app resumes or the next interval runs. */}
  }
  window.addEventListener('acs-todos-changed',refreshBadges);
  window.addEventListener('online',refreshBadges);
  document.addEventListener('visibilitychange',refreshBadges);
  function setStaffAccess(allowed){
    if(allowed&&!team){
      nav.append(overlay);
      nav.insertAdjacentHTML('beforeend','<a class="nav-item" aria-keyshortcuts="6" aria-controls="staff-footer-menu" data-tab="staff" href="#team/today">'+icon('users')+'Team</a>');
      team=nav.lastElementChild;
      team.addEventListener('click',event=>{
        if(active!=='staff'||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
        event.preventDefault();
        setExpanded(!expanded);
      });
      team.addEventListener('keydown',event=>{
        if(active==='staff'&&event.key===' '){
          event.preventDefault();
          if(!event.repeat)setExpanded(!expanded);
        }
      });
      if(active==='staff')setExpanded(true);
      void refreshBadges();
      badgeTimer=setInterval(refreshBadges,60000);
    }else if(!allowed){
      clearInterval(badgeTimer);
      ++refreshId;
      todoCounts={mine:0,others:0};
      paintBadges();
      team?.remove();
      team=null;
      overlay.remove();
    }
    select(active,location.hash.split('/').slice(1).join('/'));
  }
  window.addEventListener('acs-staff-denied',()=>{++refreshId;todoCounts={mine:0,others:0};paintBadges();});
  setStaffAccess(staffAccess);
  window.addEventListener('acs-staff-access',event=>setStaffAccess(event.detail));
  return (tab,singDestination='#songs',part='')=>{
    if(sing.getAttribute('href')!==singDestination)sing.setAttribute('href',singDestination);
    select(tab,part);
  };
}

// Arrow keys navigate spatially; j/k move vertically and h/l jump to the ends.
// Document order is the fallback for linear lists.
export const itemDirection=key=>({ArrowLeft:'left',h:'first',ArrowDown:'down',j:'down',ArrowUp:'up',k:'up',ArrowRight:'right',l:'last'})[key];

export function directionalItemIndex(rects,index,direction){
  if(!rects.length)return -1;
  if(direction==='first'||direction==='last')return direction==='first'?0:rects.length-1;
  if(index<0||index>=rects.length)return -1;
  const horizontal=direction==='left'||direction==='right';
  const sign=direction==='left'||direction==='up'?-1:1;
  const axis=horizontal?['left','right']:['top','bottom'];
  const cross=horizontal?['top','bottom']:['left','right'];
  const origin=rects[index];
  const center=(rect,[start,end])=>(rect[start]+rect[end])/2;
  const size=(rect,[start,end])=>rect[end]-rect[start];
  const overlap=(a,b,[start,end])=>Math.min(a[end],b[end])-Math.max(a[start],b[start]);
  let best=-1,bestScore=Infinity;
  for(const [i,rect] of rects.entries()){
    if(i===index)continue;
    const distance=sign*(center(rect,axis)-center(origin,axis));
    if(distance<=1||overlap(rect,origin,axis)>Math.min(size(rect,axis),size(origin,axis))/2)continue;
    const crossDistance=Math.abs(center(rect,cross)-center(origin,cross));
    const crossGap=Math.max(0,-overlap(rect,origin,cross));
    const score=distance+.35*crossDistance+3*crossGap;
    if(score<bestScore){bestScore=score;best=i;}
  }
  return best<0?Math.max(0,Math.min(rects.length-1,index+sign)):best;
}

const primaryItem='a.list-row,.list-row a[href],button.list-row,a.collection,a.song-row,a.media-collection-card,a.messages-item,a.glimmer-profile,.grid>a[href],[role="listitem"] a[href]';
const navigationItem=primaryItem+',a[href]:not(.icon-button,.chat-icon,.story-circle),button.button,button.messages-item,summary,button[data-start-seven-minutes]';
export function focusDirectionalItem(root,direction,{ordered=false,selector=navigationItem,preferPrimary=true}={}){
  if(!root||root.hidden)return false;
  const items=[...root.querySelectorAll(selector)].filter(item=>
    item.tabIndex>=0&&!item.matches(':disabled,[aria-disabled="true"]')&&!item.closest('[inert],[hidden],dialog:not([open])')&&
    item.getClientRects().length>0&&getComputedStyle(item).visibility==='visible');
  if(!items.length)return false;
  const forward=direction==='down'||direction==='right';
  const initial=preferPrimary?items.filter(item=>item.matches(primaryItem)):[];
  const choices=initial.length?initial:items;
  const list=ordered?choices:items;
  const index=list.indexOf(document.activeElement);
  const next=direction==='first'?choices[0]:direction==='last'?choices.at(-1):
    index<0?(ordered||forward?choices[0]:choices.at(-1)):
    ordered?list[Math.max(0,Math.min(list.length-1,index+(forward?1:-1)))]:
      list[directionalItemIndex(list.map(item=>item.getBoundingClientRect()),index,direction)];
  if(!next)return false;
  next.focus({preventScroll:true});
  next.scrollIntoView({block:'nearest',inline:'nearest'});
  if(!next.closest('main'))return true;
  // WebKit can ignore scroll-container padding for nearest alignment.
  const rect=next.getBoundingClientRect();
  const bounds=window.ACSViewport?.bounds();
  const top=(bounds?.top??0)+6,bottom=(bounds?.bottom??window.innerHeight)-6;
  if(rect.height<=bottom-top){
    if(rect.bottom>bottom)document.querySelector('#page-scroll')?.scrollBy(0,rect.bottom-bottom);
    else if(rect.top<top)document.querySelector('#page-scroll')?.scrollBy(0,rect.top-top);
  }
  return true;
}
