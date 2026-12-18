import {headcountColumns,headcountSeries} from '../headcount-calc.js';
import {api} from '../api.js';
import {showDialog,esc,iconButton} from '../ui.js';
import {downloadEventCsv,eventCsvRows} from './events-rsvp.js';

export function summarizeSeries(occurrences,attendees) {
  const rows=new Map(occurrences.map(event=>[event.id,{...event,registered:0,walkIns:0,absent:0,unmarked:0,going:0,notGoing:0,goingPresent:0,roster:0}]));
  for(const person of attendees){
    const row=rows.get(person.eventId);
    if(!row)continue;
    row.roster++;
    if(person.status==='present')row[person.walkIn?'walkIns':'registered']++;
    else if(person.status==='absent')row.absent++;
    else row.unmarked++;
    if(person.rsvp==='going'){
      row.going++;
      if(person.status==='present')row.goingPresent++;
    }else if(person.rsvp==='not_going')row.notGoing++;
  }
  return [...rows.values()].map(row=>({...row,total:row.registered+row.walkIns,recorded:row.registered+row.walkIns+row.absent>0}));
}
const date=value=>new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'2-digit'});
const percent=(n,d)=>d?Math.round(n/d*100)+'%':'—';
const headings=['Date','Event','State','Checked in','Account check-ins','Walk-ins','Absent','Unmarked','Going RSVP','Not going RSVP','Going RSVP check-in rate','Roster'];
const state=row=>row.archivedAt!=null?'Archived':!row.published?'Draft':(row.ends??row.starts)>=Date.now()?'Upcoming':'Past';
const cells=row=>[date(row.starts),row.title,state(row),row.total,row.registered,row.walkIns,row.absent,row.unmarked,row.going,row.notGoing,percent(row.goingPresent,row.going),row.roster];
// A cell may be {html} for a link or button; everything else is escaped text.
const cell=v=>v&&typeof v==='object'&&'html' in v?v.html:esc(v);
const table=(headers,rows)=>'<div class="series-table-scroll" tabindex="0"><table class="series-table"><thead><tr>'+headers.map(h=>'<th scope="col">'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map((v,i)=>i===0?'<th scope="row">'+cell(v)+'</th>':'<td>'+cell(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const rollCallLink=row=>({html:'<a href="#events/'+encodeURIComponent(row.id)+'/roll-call" data-event-tool>Roll call</a>'});
const personButton=name=>({html:'<button type="button" class="text-button series-person" data-person="'+esc(name)+'">'+esc(name)+'</button>'});

const sum=(rows,key)=>rows.reduce((n,r)=>n+r[key],0);
const fmt=n=>n.toLocaleString(undefined,{maximumFractionDigits:1});
export function seriesInsights(rows,attendees){
  const recorded=rows.filter(r=>r.recorded);
  const accounts=new Map();
  for(const p of attendees)if(!p.walkIn&&p.status==='present')accounts.set(p.id,(accounts.get(p.id)||0)+1);
  return {recorded,total:sum(recorded,'total'),peak:Math.max(0,...recorded.map(r=>r.total)),
    registered:sum(recorded,'registered'),walkIns:sum(recorded,'walkIns'),
    going:sum(recorded,'going'),goingPresent:sum(recorded,'goingPresent'),
    absent:sum(recorded,'absent'),unmarked:sum(recorded,'unmarked'),
    unique:accounts.size,repeat:[...accounts.values()].filter(n=>n>1).length};
}
const legend=items=>'<div class="series-legend">'+items.map(([label,value,color])=>'<span><i class="series-swatch '+color+'"></i>'+esc(label)+'<strong>'+esc(value)+'</strong></span>').join('')+'</div>';
const bar=(items,total,label)=>total?'<div class="series-composition" role="img" aria-label="'+esc(label)+'">'+items.map(([name,value,color])=>'<span class="'+color+'" style="width:'+value/total*100+'%" title="'+esc(name+': '+value)+'"></span>').join('')+'</div>':'<p class="series-empty">No data recorded yet.</p>';
function chart(rows,metric){
  if(!rows.length)return '<p class="series-empty">'+(metric==='rsvp'?'No events in this selection.':'No marked attendance yet.')+'</p>';
  const rate=metric==='rate',compare=metric==='attendance';
  if(rate&&!rows.some(r=>r.going))return '<p class="series-empty">No Going RSVPs at recorded occurrences.</p>';
  const value=r=>rate?(r.going?r.goingPresent/r.going*100:null):compare?r.total:r.going;
  const max=rate?100:Math.max(4,...rows.map(r=>Math.max(value(r)||0,compare?r.going:0)));
  const step=rate?25:Math.ceil(max/4),ceiling=step*4;
  const w=350,h=196,left=38,right=12,top=14,bottom=34;
  const x=i=>rows.length===1?(left+w-right)/2:left+i*(w-left-right)/(rows.length-1);
  const y=n=>h-bottom-n*(h-top-bottom)/ceiling;
  const path=fn=>{let previous=false;return rows.map((r,i)=>{const v=fn(r);if(v===null){previous=false;return '';}const point=(previous?'L':'M')+x(i)+' '+y(v);previous=true;return point;}).join(' ');};
  const indices=[...new Set([0,Math.floor((rows.length-1)/2),rows.length-1])];
  const label=rate?'Going RSVP check-in rate':compare?'Check-ins and Going RSVPs':'Going RSVPs';
  return '<svg class="series-trend" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="'+label+' by occurrence; exact values in occurrence totals">'+
    [0,1,2,3,4].map(i=>'<line x1="'+left+'" x2="'+(w-right)+'" y1="'+y(step*i)+'" y2="'+y(step*i)+'" class="series-gridline"/><text x="'+(left-6)+'" y="'+(y(step*i)+4)+'" text-anchor="end">'+step*i+(rate?'%':'')+'</text>').join('')+
    (compare?'<path d="'+path(r=>r.going)+'" class="series-rsvp-line"/>':'')+
    '<path d="'+path(value)+'" class="series-main-line"/>'+
    rows.map((r,i)=>{const v=value(r);return (compare?'<circle cx="'+x(i)+'" cy="'+y(r.going)+'" r="2.8" class="series-rsvp-point"><title>'+esc(date(r.starts)+': '+r.going+' Going RSVPs')+'</title></circle>':'')+(v===null?'':'<circle cx="'+x(i)+'" cy="'+y(v)+'" r="3.5" class="series-main-point"><title>'+esc(date(r.starts)+': '+(rate?percent(r.goingPresent,r.going):v))+'</title></circle>');}).join('')+
    indices.map(i=>'<text x="'+x(i)+'" y="'+(h-11)+'" text-anchor="'+(rows.length===1?'middle':i===0?'start':i===rows.length-1?'end':'middle')+'">'+esc(date(rows[i].starts))+'</text>').join('')+
    '</svg>'+ (compare?'<div class="series-inline-key"><span><i class="series-swatch series-blue"></i>Check-ins</span><span><i class="series-dash"></i>Going RSVPs</span></div>':'')+
    (rate?'<p class="muted series-caption">Occurrences without Going RSVPs have no rate.</p>':'');
}
function overview(rows,attendees,all=false){
  const s=seriesInsights(rows,attendees);
  const mix=[['Account check-ins',s.registered,'series-blue'],['Walk-ins',s.walkIns,'series-teal']];
  const response=[['Checked in',s.goingPresent,'series-teal'],['Not checked in',s.going-s.goingPresent,'series-neutral']];
  const marks=[['Checked in',s.total,'series-blue'],['Absent',s.absent,'series-gold'],['Unmarked',s.unmarked,'series-neutral']];
  return '<div class="series-kpis">'+[['Total check-ins',fmt(s.total)],['Average attendance',s.recorded.length?fmt(s.total/s.recorded.length):'—'],['Peak attendance',s.recorded.length?fmt(s.peak):'—'],['Going RSVP check-in rate',percent(s.goingPresent,s.going)],['Recorded occurrences',s.recorded.length+' / '+rows.length],['Returning accounts',fmt(s.repeat)+' / '+fmt(s.unique)]].map(([label,v])=>'<div class="series-kpi"><span>'+label+'</span><strong>'+v+'</strong></div>').join('')+'</div>'+
    '<section class="series-card"><div class="series-chart-head"><div><h3>Attendance over time</h3><p class="muted series-caption">'+(all?'Check-ins: recorded events · RSVPs: all events':'Recorded occurrences · oldest to newest')+'</p></div><label class="field">Chart metric<select data-metric><option value="attendance">Check-ins vs RSVPs</option><option value="rate">RSVP check-in rate</option><option value="rsvp">Going RSVPs</option></select></label></div><div data-chart></div></section>'+
    '<div class="series-grid"><section class="series-card"><h3>Attendance mix</h3><p class="muted series-caption">All recorded check-ins</p>'+bar(mix,s.total,'Attendance mix: '+s.registered+' account check-ins, '+s.walkIns+' walk-ins')+legend(mix.map(([l,v,c])=>[l,fmt(v)+' · '+percent(v,s.total),c]))+'</section>'+
    '<section class="series-card"><h3>RSVP follow-through</h3><p class="muted series-caption">Going RSVPs at recorded occurrences</p>'+bar(response,s.going,'RSVP follow-through: '+percent(s.goingPresent,s.going))+legend(response.map(([l,v,c])=>[l,fmt(v),c]))+'</section>'+
    '<section class="series-card"><h3>Roster status</h3><p class="muted series-caption">Recorded occurrences only</p>'+bar(marks,s.total+s.absent+s.unmarked,'Roster status: '+marks.map(([l,v])=>l+' '+v).join(', '))+legend(marks.map(([l,v,c])=>[l,fmt(v),c]))+'</section>'+
    '<section class="series-card"><h3>Returning attendees</h3><p class="muted series-caption">Distinct accounts checked in; walk-ins excluded</p>'+bar([['Returned',s.repeat,'series-teal'],['Attended once',s.unique-s.repeat,'series-neutral']],s.unique,'Returning accounts: '+s.repeat+' of '+s.unique)+legend([['Attended more than once',fmt(s.repeat),'series-teal'],['Attended once',fmt(s.unique-s.repeat),'series-neutral']])+'</section></div>';
}
export function filterEventStats(data,{from='',until='',category='',audience='',status='',kind='',query=''}={}){
  const day=value=>{const d=new Date(value);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
  const occurrences=data.occurrences.filter(e=>{
    const date=day(e.starts);
    return (!from||date>=from)&&(!until||date<=until)&&(!category||e.category===category)&&
      (!audience||e.audience===audience)&&(!status||state(e)===status)&&
      (!kind||(kind==='series')===Boolean(e.series_id))&&(!query||e.title.toLowerCase().includes(query.trim().toLowerCase()));
  });
  const ids=new Set(occurrences.map(e=>e.id));
  return {occurrences,attendees:data.attendees.filter(p=>ids.has(p.eventId))};
}
export function eventBreakdown(rows,key){
  const groups=new Map();
  for(const row of rows){
    const label=key(row)||'Unspecified';
    const group=groups.get(label)??{label,events:0,recorded:0,total:0,going:0,notGoing:0,goingPresent:0,recordedGoing:0};
    group.events++;group.going+=row.going;group.notGoing+=row.notGoing;
    if(row.recorded){group.recorded++;group.total+=row.total;group.goingPresent+=row.goingPresent;group.recordedGoing+=row.going;}
    groups.set(label,group);
  }
  return [...groups.values()];
}
function breakdown(rows){
  const headers=['Group','Events','Recorded','Check-ins','Average','Going RSVPs','Not going','RSVP check-in rate'];
  const groups=(label,key,chronological=false)=>{
    const items=eventBreakdown(rows,key);
    items.sort(chronological?(a,b)=>a.label.localeCompare(b.label):(a,b)=>b.total-a.total||a.label.localeCompare(b.label));
    return '<details class="series-card series-details"><summary>'+label+'</summary>'+table(headers,items.map(r=>[r.label,r.events,r.recorded,r.total,r.recorded?fmt(r.total/r.recorded):'—',r.going,r.notGoing,percent(r.goingPresent,r.recordedGoing)]))+'</details>';
  };
  const seriesLabels=new Map();
  for(const r of rows)if(r.series_id&&!seriesLabels.has(r.series_id))seriesLabels.set(r.series_id,r.title+' · '+date(r.starts)+' · '+r.series_id.slice(0,8));
  const ranked=[...rows].filter(r=>r.recorded).sort((a,b)=>b.total-a.total).slice(0,10);
  const max=ranked[0]?.total||1;
  return '<section class="series-card"><h3>All-event totals</h3><div class="series-kpis">'+[
    ['Events',rows.length],['Past',rows.filter(r=>state(r)==='Past').length],['Upcoming',rows.filter(r=>state(r)==='Upcoming').length],
    ['Drafts',rows.filter(r=>state(r)==='Draft').length],['Archived',rows.filter(r=>state(r)==='Archived').length],
    ['Going RSVPs',sum(rows,'going')],['Not going RSVPs',sum(rows,'notGoing')],['Repeating occurrences',rows.filter(r=>r.series_id).length],
    ['Distinct series',new Set(rows.map(r=>r.series_id).filter(Boolean)).size]
  ].map(([label,value])=>'<div class="series-kpi"><span>'+label+'</span><strong>'+fmt(value)+'</strong></div>').join('')+'</div></section>'+
    '<section class="series-card"><h3>Top events by attendance</h3>'+ (ranked.length?ranked.map(r=>'<div class="event-rank"><span>'+esc(r.title)+' <small>'+esc(date(r.starts))+'</small></span><strong>'+fmt(r.total)+'</strong><div class="series-composition" aria-hidden="true"><span class="series-blue" style="width:'+r.total/max*100+'%"></span></div></div>').join(''):'<p class="muted">No recorded attendance.</p>')+'</section>'+
    groups('Monthly totals',r=>new Date(r.starts).getFullYear()+'-'+String(new Date(r.starts).getMonth()+1).padStart(2,'0'),true)+
    groups('By category',r=>r.category)+groups('By audience',r=>r.audience)+groups('By event type',r=>r.series_id?'Repeating':'One-time')+groups('By series',r=>r.series_id?seriesLabels.get(r.series_id):'One-time events')+groups('By event title',r=>r.title);
}

// Upper Room Overview: stacked weekly headcount by group (sheet colors replaced by the
// validated categorical order), with Highest and Average rows like the sheet.
const headcountAreas=[['gt','GT'],['college','Other college-age'],['community','Community Saints'],['team','Team']];
function headcountOverview(occurrences,attendees){
  const {weeks,highest,average}=headcountSeries(occurrences,attendees);
  if(!weeks.length)return '<section class="series-card headcount-overview"><h3>Weekly headcount</h3><p class="muted">No weeks are checked in yet.</p></section>';
  const w=640,h=230,left=34,right=10,top=10,bottom=26,plotW=w-left-right,plotH=h-top-bottom;
  const stacks=weeks.map(week=>{let base=0;return headcountAreas.map(([key])=>{const value=week.totals[key].total;const band=[base,base+value];base+=value;return band;});});
  const max=Math.max(4,...weeks.map(week=>week.totals.total.total));
  const step=max<=20?5:max<=60?10:20,ceiling=Math.ceil(max/step)*step;
  const x=i=>left+(weeks.length===1?plotW/2:i*plotW/(weeks.length-1)),y=v=>top+plotH-v/ceiling*plotH;
  const grid=[];for(let v=0;v<=ceiling;v+=step)grid.push('<line class="series-gridline" x1="'+left+'" x2="'+(w-right)+'" y1="'+y(v)+'" y2="'+y(v)+'"/><text class="headcount-axis" x="'+(left-6)+'" y="'+(y(v)+4)+'" text-anchor="end">'+v+'</text>');
  const areas=headcountAreas.map(([key],layer)=>{
    const upper=stacks.map((band,i)=>x(i)+','+y(band[layer][1])).join(' ');
    const lower=stacks.map((band,i)=>x(i)+','+y(band[layer][0])).reverse().join(' ');
    return '<polygon class="headcount-area headcount-'+key+'" points="'+upper+' '+lower+'"/>';
  }).join('');
  const every=Math.ceil(weeks.length/(w<500?4:8));
  const labels=weeks.map((week,i)=>i%every===0||i===weeks.length-1?'<text class="headcount-axis" x="'+x(i)+'" y="'+(h-8)+'" text-anchor="middle">'+date(week.starts)+'</text>':'').join('');
  const hits=weeks.map((week,i)=>{
    const half=weeks.length===1?plotW/2:plotW/(weeks.length-1)/2;
    return '<rect class="headcount-hit" data-week="'+i+'" x="'+Math.max(left,x(i)-half)+'" y="'+top+'" width="'+(Math.min(w-right,x(i)+half)-Math.max(left,x(i)-half))+'" height="'+plotH+'"/>';
  }).join('');
  const legend='<ul class="headcount-legend">'+headcountAreas.map(([key,label])=>'<li><span class="headcount-swatch headcount-'+key+'"></span>'+esc(label)+'</li>').join('')+'</ul>';
  const header=['Date',...headcountColumns.map(column=>column.label)];
  const rows=weeks.map(week=>[date(week.starts),...week.values]);
  const tableRows=[...rows,[{html:'<strong>Highest</strong>'},...highest],[{html:'<strong>Average</strong>'},...average]];
  return '<section class="series-card headcount-overview" data-headcount-overview><div class="series-card-head"><h3>Weekly headcount</h3><button type="button" class="button outline" data-export-headcount>Export headcount</button></div>'+
    legend+'<div class="headcount-chart"><svg class="series-trend headcount-trend" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="Weekly headcount by group, '+weeks.length+' weeks. The table below lists each week.">'+grid.join('')+areas+'<line class="headcount-cursor" data-cursor x1="0" x2="0" y1="'+top+'" y2="'+(top+plotH)+'" hidden/>'+labels+hits+'</svg><div class="headcount-tip" data-tip hidden></div></div>'+
    '<div class="series-kpis headcount-kpis"><div class="series-kpi"><span>Highest total</span><strong>'+highest.at(-1)+'</strong></div><div class="series-kpi"><span>Average total</span><strong>'+average.at(-1)+'</strong></div><div class="series-kpi"><span>Weeks counted</span><strong>'+weeks.length+'</strong></div></div>'+
    '<details class="series-details"><summary>Week by week</summary><p class="muted series-caption">Swipe sideways to see all columns. New GT counts people marked New for that school year.</p>'+table(header,tableRows)+'</details></section>';
}
function bindHeadcountOverview(root,occurrences,attendees,exportEvent){
  const section=root.querySelector('[data-headcount-overview]');
  if(!section)return;
  const {weeks,highest,average}=headcountSeries(occurrences,attendees);
  const svg=section.querySelector('svg'),tip=section.querySelector('[data-tip]'),cursor=section.querySelector('[data-cursor]');
  const show=index=>{
    const week=weeks[index];if(!week)return;
    const hit=section.querySelector('[data-week="'+index+'"]');
    const cx=Number(hit.getAttribute('x'))+Number(hit.getAttribute('width'))/2;
    cursor.setAttribute('x1',cx);cursor.setAttribute('x2',cx);cursor.hidden=false;
    tip.innerHTML='<strong>'+esc(date(week.starts))+' · '+week.totals.total.total+' total</strong>'+headcountAreas.slice().reverse().map(([key,label])=>'<span><i class="headcount-swatch headcount-'+key+'"></i>'+esc(label)+' '+week.totals[key].total+' <small>('+week.totals[key].brother+' B · '+week.totals[key].sister+' S)</small></span>').join('');
    tip.hidden=false;
    const box=svg.getBoundingClientRect(),scale=box.width/svg.viewBox.baseVal.width;
    tip.style.left=Math.min(Math.max(cx*scale-tip.offsetWidth/2,0),box.width-tip.offsetWidth)+'px';
  };
  const hide=()=>{tip.hidden=true;cursor.hidden=true;};
  svg.addEventListener('pointermove',move=>{const index=move.target.closest('[data-week]')?.dataset.week;if(index!==undefined)show(Number(index));});
  svg.addEventListener('pointerleave',hide);
  section.querySelector('[data-export-headcount]').onclick=()=>downloadEventCsv(exportEvent,'headcount',eventCsvRows([['Date',...headcountColumns.map(column=>column.label)],...weeks.map(week=>[date(week.starts),...week.values]),['Highest',...highest],['Average',...average]]));
}

export function openEventSeriesStats(root,event,options={}){
  return statsTool(root,{event,...options});
}

// Statistics as a page. With an id: that event's series (or the event alone when it
// does not repeat). Without one: every event, optionally pre-filtered by title.
export function renderEventStatsPage(host,{id,query='',onEvent}={}){
  return statsTool(host,{id,query,onEvent,inline:true});
}

function statsTool(root,{event,id=event?.id,query='',onEvent,inline=false}){
  const all=!id;
  let title=all?'All events statistics':'Series statistics';
  let exportEvent=event??{title:'All events',starts:Date.now()};
  const dialog=document.createElement(inline?'section':'dialog');
  dialog.className=inline?'event-stats-page stack':'event-response-dialog event-series-dialog';
  dialog.setAttribute('aria-label',all||!event?title:title+' for '+event.title);
  let closed=false;
  const isOpen=()=>inline?!closed&&dialog.isConnected:dialog.open;
  dialog.innerHTML=(inline?'':'<div class="dialog-head"><div><h2 data-stats-title>'+title+'</h2><p class="muted series-title" data-stats-subtitle>'+esc(all?'Every one-time and repeating event':event?.title??'')+'</p></div>'+iconButton('x','Close statistics')+'</div>')+
    '<div class="'+(inline?'':'dialog-content ')+'stack"><div class="series-toolbar">'+iconButton('refresh','Refresh statistics',{attributes:'data-refresh'})+'<button class="button outline" data-export disabled>Export totals</button><button class="button outline" data-export-people disabled>Export attendance</button></div><p role="status" data-status></p><div data-filters></div><div class="series-dashboard" data-results></div></div>';
  const result=dialog.querySelector('[data-results]'),status=dialog.querySelector('[data-status]');
  const refresh=dialog.querySelector('[data-refresh]'),download=dialog.querySelector('[data-export]'),peopleDownload=dialog.querySelector('[data-export-people]');
  let raw,data,rows,controller,single=false;
  const teardown=()=>{if(closed)return;closed=true;controller?.abort();if(!inline)dialog.remove();};
  if(!inline){
    dialog.querySelector('.dialog-head button').onclick=()=>dialog.close();
    dialog.addEventListener('close',teardown,{once:true});
  }else (root.closest('#view > div')??root).addEventListener('panelhide',teardown,{once:true});
  // Opening a roll call from a popup leaves the popup behind; a page keeps its place in history.
  if(!inline)dialog.addEventListener('click',click=>{if(click.target.closest('a[href^="#events/"]'))dialog.close();});
  function render(){
    const recorded=rows.filter(r=>r.recorded);
    const caption=single?'This event does not repeat, so these totals cover this occurrence. Compare it with other events in All events statistics.':'Drafts, upcoming and archived occurrences are included in totals and history. Attendance averages and charts exclude occurrences with no marked attendance.';
    result.innerHTML=(raw.headcount?headcountOverview(data.occurrences,data.attendees):'')+overview(rows,data.attendees,all)+(all?breakdown(rows):'')+'<p class="muted series-caption">'+caption+'</p>'+
      '<details class="series-card series-details"><summary>Attendance breakdown</summary>'+table(['Metric','Total','Average','Highest'],[['Checked in','total'],['Account check-ins','registered'],['Walk-ins','walkIns'],['Absent','absent'],['Going RSVPs','going']].map(([label,key])=>[label,sum(recorded,key),recorded.length?fmt(sum(recorded,key)/recorded.length):'—',recorded.length?Math.max(...recorded.map(r=>r[key])):'—']))+'</details>'+
      '<details class="series-card series-details"'+(single?' open':'')+'><summary>Occurrence totals <small>'+rows.length+' occurrences</small></summary><p class="muted series-caption">Swipe sideways to see all columns. Roll call opens that occurrence’s attendance.</p>'+table(all?[...headings,'Category','Audience','Series ID','Roll call']:[...headings,'Roll call'],rows.map(r=>all?[...cells(r),r.category||'',r.audience||'',r.series_id||'',rollCallLink(r)]:[...cells(r),rollCallLink(r)]))+'</details>'+
      '<details class="series-card series-details" data-history><summary>Attendance history</summary><p class="muted series-caption">Select an occurrence or search for an attendee. Select a name to see only that person. Walk-ins are separate records even if names match. '+(all?'All occurrences shows a summary by attendee.':'✓ = checked in; — = no roster entry.')+'</p><div class="form-grid"><label class="field">Occurrence<select data-occurrence><option value="">All occurrences</option>'+rows.map(r=>'<option value="'+esc(r.id)+'">'+esc(date(r.starts)+' · '+r.title)+'</option>').join('')+'</select></label><label class="field">Find attendee<input type="search" data-search placeholder="Search names"></label></div><p data-occurrence-link></p><div data-people></div></details>';
    if(raw.headcount)bindHeadcountOverview(result,data.occurrences,data.attendees,exportEvent);
    const metric=result.querySelector('[data-metric]');
    const draw=()=>{result.querySelector('[data-chart]').innerHTML=chart(all&&metric.value==='rsvp'?rows:recorded,metric.value);};
    metric.onchange=draw;draw();
    const selected=result.querySelector('[data-occurrence]'),search=result.querySelector('[data-search]'),target=result.querySelector('[data-people]');
    const occurrenceLink=result.querySelector('[data-occurrence-link]');
    const dates=new Map(rows.map(r=>[r.id,date(r.starts)]));
    function renderPeople(){
      occurrenceLink.innerHTML=selected.value?'<a class="button outline" href="#events/'+encodeURIComponent(selected.value)+'/roll-call" data-event-tool>Open roll call for '+esc(dates.get(selected.value))+'</a>':'';
      const entries=data.attendees.filter(p=>(!selected.value||p.eventId===selected.value)&&p.name.toLowerCase().includes(search.value.trim().toLowerCase()));
      if(!selected.value){
        const people=new Map();
        for(const p of entries){
          const key=p.walkIn?p.eventId+':'+p.id:p.id;
          if(!people.has(key))people.set(key,{name:p.name,type:p.walkIn?'Walk-in':'Account',marks:new Map()});
          people.get(key).marks.set(p.eventId,p.status);
        }
        if(all){
          const totals=[...people.values()].map(p=>[p.name,p.type,[...p.marks.values()].filter(s=>s==='present').length,[...p.marks.values()].filter(s=>s==='absent').length,[...p.marks.values()].filter(s=>s==='unmarked').length,p.marks.size]).sort((a,b)=>b[2]-a[2]||a[0].localeCompare(b[0]));
          target.innerHTML=totals.length?table(['Name','Type','Check-ins','Absent','Unmarked','Roster entries'],totals.map(([name,...rest])=>[personButton(name),...rest])):'<p class="muted">No matching attendees.</p>';
          return;
        }
        target.innerHTML=people.size?table(['Name','Type','Check-ins',...rows.map(r=>date(r.starts))],[...people.values()].map(p=>[personButton(p.name),p.type,[...p.marks.values()].filter(s=>s==='present').length,...rows.map(r=>({present:'✓',absent:'Absent',unmarked:'Unmarked'})[p.marks.get(r.id)]??'—')])):'<p class="muted">No matching attendees.</p>';
        return;
      }
      target.innerHTML=entries.length?table(['Name','Date','Type','RSVP','Attendance'],entries.map(p=>[personButton(p.name),dates.get(p.eventId),p.walkIn?'Walk-in':'Account',p.rsvp==='going'?'Going':p.rsvp==='not_going'?'Not going':'—',p.status==='present'?'Checked in':p.status==='absent'?'Absent':'Unmarked'])):'<p class="muted">No matching attendees.</p>';
    }
    selected.onchange=search.oninput=renderPeople;
    target.onclick=click=>{
      const person=click.target.closest('[data-person]')?.dataset.person;
      if(person===undefined)return;
      search.value=person;
      selected.value='';
      renderPeople();
      search.focus({preventScroll:true});
    };
    renderPeople();
  }
  function filter(){
    const values=all?Object.fromEntries(new FormData(dialog.querySelector('[data-stats-filter]'))):{};
    data=all?filterEventStats(raw,values):raw;
    rows=summarizeSeries(data.occurrences,data.attendees);
    render();
  }
  function filters(){
    const area=dialog.querySelector('[data-filters]');
    const previous=area.querySelector('form')?Object.fromEntries(new FormData(area.querySelector('form'))):{query};
    const select=(key,label,options)=>'<label class="field">'+label+'<select aria-label="'+label+'" name="'+key+'"><option value="">All</option>'+options.map(([value,label])=>'<option value="'+esc(value)+'">'+esc(label)+'</option>').join('')+'</select></label>';
    const options=key=>[...new Set(raw.occurrences.map(r=>r[key]).filter(Boolean))].sort().map(v=>[v,v]);
    area.innerHTML='<form class="series-card" data-stats-filter><h3>Filter events</h3><div class="form-grid"><label class="field">From<input type="date" name="from"></label><label class="field">Through<input type="date" name="until"></label>'+
      select('category','Category',options('category'))+select('audience','Audience',options('audience'))+
      select('status','Event status',['Past','Upcoming','Draft','Archived'].map(v=>[v,v]))+select('kind','Event type',[['series','Repeating'],['single','One-time']])+
      '<label class="field">Find event<input type="search" name="query" placeholder="Event title"></label></div><div class="form-actions"><button type="submit" class="button primary">Apply filters</button><button type="reset" class="button outline">Clear filters</button></div></form>';
    const form=area.querySelector('form');
    for(const [key,value] of Object.entries(previous))if(form.elements[key])form.elements[key].value=value;
    form.elements.query.oninput=filter;
    form.onsubmit=e=>{e.preventDefault();filter();};
    form.onreset=()=>setTimeout(()=>{if(isOpen())filter();},0);
  }
  async function load(){
    controller?.abort();controller=new AbortController();
    refresh.disabled=true;status.textContent='Loading event statistics…';
    try{
      raw=await api(all?'events?view=stats':'events/'+encodeURIComponent(id)+'/series-stats',{signal:controller.signal});
      if(!isOpen())return;
      single=Boolean(raw.single);
      if(!all){
        const current=raw.occurrences.find(r=>r.id===id)??raw.occurrences[0];
        if(current){
          event={...current,...event};
          exportEvent=event;
          title=single?'Event statistics':'Series statistics';
          const heading=dialog.querySelector('[data-stats-title]'),subtitle=dialog.querySelector('[data-stats-subtitle]');
          if(heading)heading.textContent=title;
          if(subtitle)subtitle.textContent=event.title;
          dialog.setAttribute('aria-label',title+' for '+event.title);
          onEvent?.(event,{single,title});
        }
      }
      if(all)filters();
      filter();download.disabled=peopleDownload.disabled=false;status.textContent='';
    }catch(error){if(isOpen())status.textContent=error.message;}
    finally{refresh.disabled=false;}
  }
  refresh.onclick=load;
  const totalsName=()=>all?'event-totals':single?'event-totals':'series-totals';
  download.onclick=()=>downloadEventCsv(exportEvent,totalsName(),eventCsvRows(all?[[...headings,'Category','Audience','Series ID'],...rows.map(r=>[...cells(r),r.category||'',r.audience||'',r.series_id||''])]:[headings,...rows.map(cells)]));
  peopleDownload.onclick=()=>{const byId=new Map(rows.map(r=>[r.id,r]));downloadEventCsv(exportEvent,all?'event-attendance':single?'event-attendance':'series-attendance',eventCsvRows([['Name','Date','Occurrence ID','Event','Type','RSVP','Attendance'],...data.attendees.map(p=>[p.name,date(byId.get(p.eventId).starts),p.eventId,byId.get(p.eventId).title,p.walkIn?'Walk-in':'Account',p.rsvp,p.status])]));};
  root.append(dialog);
  if(!inline)showDialog(dialog);
  void load();
  return dialog;
}
