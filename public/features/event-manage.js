// Event manager tools shared by the event page, Admin → Events and Staff → Events.
// Roll call and statistics are routes so Back closes them, a refresh reopens them and
// a link can be sent to the person checking people in at the door.
import {api} from '../api.js';
import {esc,icon,initialProfile,empty,linkButton} from '../ui.js';

const minute=60000;
const returnKey='acs-event-tool-return';
const eventDate=new Intl.DateTimeFormat(undefined,{weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});

export const canManageEvents=()=>Boolean(initialProfile?.admin||initialProfile?.permissions?.events);
export const rollCallRoute=id=>'#events/'+encodeURIComponent(id)+'/roll-call';
export const statsRoute=id=>id?'#events/'+encodeURIComponent(id)+'/stats':'#events/stats';
export const statsSearchRoute=title=>'#events/stats/find/'+encodeURIComponent(title);

// From 30 minutes before the start until three hours after the end (two-hour default length).
export function eventIsLive(event,now=Date.now()){
  if(!event||event.archivedAt!=null||event.trashedAt!=null||!Number.isFinite(event.starts))return false;
  const end=event.ends??event.starts+120*minute;
  return now>=event.starts-30*minute&&now<=end+180*minute;
}

// The same four tools in the same order everywhere: Roll call · RSVPs · Stats · More.
// `more` is the caller's own menu (event lifecycle in Admin, timesheet options in Staff).
export function eventManagerActions(event,{more='',emphasize=eventIsLive(event),label}={}){
  return '<div class="event-manager-actions" role="group" aria-label="'+esc(label??'Manager tools for '+event.title)+'">'+
    '<a class="button '+(emphasize?'primary':'outline')+'" href="'+esc(rollCallRoute(event.id))+'" data-event-tool>'+icon('users')+'Roll call'+
      (eventIsLive(event)?'<span class="event-live-badge">Now</span>':'')+'</a>'+
    '<button type="button" class="button outline" data-manage-rsvps="'+esc(event.id)+'">RSVPs</button>'+
    '<a class="button outline" href="'+esc(statsRoute(event.id))+'" data-event-tool>Stats</a>'+more+'</div>';
}

export function bindManagerActions(container,dialogs,find,{signal}={}){
  container.addEventListener('click',async click=>{
    const control=click.target.closest('[data-manage-rsvps]');
    if(!control||control.disabled)return;
    const event=find(control.dataset.manageRsvps);
    if(!event)return;
    const {reviewEventRsvps}=await import('./events-rsvp.js');
    if(control.isConnected)reviewEventRsvps(dialogs,event);
  },{signal});
}

// Remember where each tool was opened from so its Back button can return there,
// even after moving between roll call and statistics or refreshing the page.
const readReturns=()=>{try{return JSON.parse(sessionStorage.getItem(returnKey)??'{}')??{};}catch{return {};}};
if(typeof document!=='undefined'){
  document.addEventListener('click',click=>{
    const link=click.target.closest?.('a[data-event-tool]');
    if(!link||click.defaultPrevented||click.button>0||click.metaKey||click.ctrlKey||click.shiftKey)return;
    const target=link.getAttribute('href');
    if(!target||target===location.hash)return;
    const returns=readReturns();
    returns[target]=location.hash;
    try{sessionStorage.setItem(returnKey,JSON.stringify(Object.fromEntries(Object.entries(returns).slice(-20))));}catch{}
  },true);
}

function goBack(fallback){
  const returns=readReturns(),from=returns[location.hash];
  delete returns[location.hash];
  try{sessionStorage.setItem(returnKey,JSON.stringify(returns));}catch{}
  if(from&&from!==location.hash&&history.length>1)history.back();
  else location.hash=fallback;
}

function toolPage(view,{title,fallback}){
  view.innerHTML='<header class="event-page-head event-tool-head">'+
    '<button type="button" class="button outline" data-tool-back>'+icon('back')+'Back</button>'+
    '<div class="event-tool-title"><h1 data-tool-title>'+esc(title)+'</h1><p class="muted" data-tool-subtitle></p></div>'+
    '<div class="event-tool-links" role="group" aria-label="Related tools" data-tool-links></div></header><div data-tool-body></div>';
  view.querySelector('[data-tool-back]').onclick=()=>goBack(fallback());
  return {
    body:view.querySelector('[data-tool-body]'),
    set({title:next,subtitle,links}){
      if(next!==undefined)view.querySelector('[data-tool-title]').textContent=next;
      if(subtitle!==undefined)view.querySelector('[data-tool-subtitle]').textContent=subtitle;
      if(links!==undefined)view.querySelector('[data-tool-links]').innerHTML=links;
    }
  };
}

function denied(view){
  view.innerHTML=empty('Roll call and event statistics are for event managers.',linkButton('Events','#events','primary','calendar'));
}

const describe=event=>[event.title,Number.isFinite(event.starts)?eventDate.format(event.starts):''].filter(Boolean).join(' · ');
const eventPageLink=event=>event.published&&event.archivedAt==null?'<a class="button outline" href="#events/'+esc(event.id)+'">Event page</a>':'';

export async function renderRollCall(view,id){
  if(!canManageEvents())return denied(view);
  const event={id,title:'',starts:NaN};
  const page=toolPage(view,{title:'Roll call',fallback:()=>event.published&&event.archivedAt==null?'#events/'+id:'#admin/events'});
  page.set({subtitle:'Loading event…'});
  const [{renderAttendancePage},headcountModule,headcount]=await Promise.all([
    import('./events-attendance.js'),import('./event-headcount.js'),
    api('events/'+encodeURIComponent(id)+'/headcount').catch(()=>null)
  ]);
  if(!view.isConnected)return;
  // Weekly headcount events (Upper Room) lead with the grouped checklist; RSVPs and walk-ins
  // stay available underneath. Other events get the ordinary roll call and an offer to switch.
  page.body.innerHTML='<div data-headcount></div><div data-roster></div><div data-headcount-offer></div>';
  const headcountHost=page.body.querySelector('[data-headcount]'),offer=page.body.querySelector('[data-headcount-offer]');
  let rosterHost=page.body.querySelector('[data-roster]');
  let groupedHeadcount;
  const showHeadcount=initial=>{
    offer.innerHTML='';
    // Keep the ordinary roster (and its live state) by moving it under the checklist.
    const others=document.createElement('details');
    others.className='headcount-others';
    others.innerHTML='<summary>Full roster, RSVPs and walk-ins</summary>';
    rosterHost.before(others);
    others.append(rosterHost);
    groupedHeadcount=headcountModule.mountHeadcount(headcountHost,id,{initial,dialogs:view});
  };
  if(headcount?.enabled)showHeadcount(headcount);
  else if(headcount)headcountModule.headcountOffer(offer,id,showHeadcount);
  let described=false;
  renderAttendancePage(rosterHost,event,{async onAttendanceSaved(){
    (await groupedHeadcount)?.refresh();
  },onEvent(current){
    if(described)return;
    described=true;
    page.set({subtitle:describe(current),links:
      '<button type="button" class="button outline" data-manage-rsvps="'+esc(current.id)+'">RSVPs</button>'+
      '<a class="button outline" href="'+esc(statsRoute(current.id))+'" data-event-tool>'+(current.series_id?'Series stats':'Event stats')+'</a>'+eventPageLink(current)});
    document.title='Roll call · '+current.title+' · ACS';
  }});
  bindManagerActions(view.querySelector('[data-tool-links]'),view,()=>event);
}

export async function renderEventStats(view,{id,query=''}={}){
  if(!canManageEvents())return denied(view);
  const page=toolPage(view,{title:id?'Statistics':'All events statistics',fallback:()=>id?rollCallRoute(id):'#admin/events'});
  page.set({subtitle:id?'Loading event…':query?'Events titled “'+query+'”':'Every one-time and repeating event'});
  const {renderEventStatsPage}=await import('./event-series-stats.js');
  if(!view.isConnected)return;
  renderEventStatsPage(page.body,{id,query,onEvent(event,{single,title}){
    page.set({title,subtitle:describe(event),links:
      '<a class="button outline" href="'+esc(rollCallRoute(event.id))+'" data-event-tool>'+icon('users')+'Roll call</a>'+
      (single?'<a class="button outline" href="'+esc(statsSearchRoute(event.title))+'" data-event-tool>Compare with all events</a>':'')+
      '<a class="button outline" href="#events/stats" data-event-tool>All events statistics</a>'});
    document.title=title+' · '+event.title+' · ACS';
  }});
  if(!id)document.title='All events statistics · ACS';
}

// #events/stats, #events/stats/find/<title>, #events/<id>/roll-call, #events/<id>/stats
export function eventToolRoute(part){
  const [first,second,...rest]=String(part??'').split('/');
  if(first==='stats'){
    let query='';
    if(second==='find')try{query=decodeURIComponent(rest.join('/'));}catch{}
    return {tool:'stats',query};
  }
  if(first&&(second==='roll-call'||second==='stats')&&!rest.length)return {tool:second,id:first};
  return null;
}

export function renderEventTool(view,part){
  const route=eventToolRoute(part);
  if(route.tool==='roll-call')return renderRollCall(view,route.id);
  return renderEventStats(view,{id:route.id,query:route.query});
}
