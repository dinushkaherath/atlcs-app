import {api} from '../api.js';
import {esc} from '../ui.js';

const dayMs=86400000;
const date=ms=>new Date(ms).toISOString().slice(0,10);
const number=value=>(Number(value)||0).toLocaleString(undefined,{maximumFractionDigits:1});
const minutes=seconds=>number((seconds||0)/60);
const rate=row=>row.plays?Math.round(100*row.completed/row.plays)+'%':'—';
const metrics={
  plays:{label:'Qualified plays',value:r=>r.plays||0},
  listeners:{label:'Unique browsers',value:r=>r.listeners||0},
  seconds:{label:'Minutes played',value:r=>(r.seconds||0)/60},
  downloads:{label:'Downloads',value:r=>r.downloads||0}
};
const shortDate=ms=>new Date(ms).toLocaleDateString(undefined,{month:'short',day:'numeric',timeZone:'UTC'});
const fullDate=ms=>new Date(ms).toLocaleDateString(undefined,{dateStyle:'medium',timeZone:'UTC'});

export function formatBreakdown(sources){
  const groups=new Map();
  for(const row of sources){
    const key=row.source;
    if(!groups.has(key))groups.set(key,{label:({audio:'Audio',video:'Video',youtube:'YouTube'})[key]||key,plays:0,seconds:0,completed:0,downloads:0});
    const group=groups.get(key);
    for(const field of ['plays','seconds','completed','downloads'])group[field]+=Number(row[field])||0;
  }
  return [...groups.values()].sort((a,b)=>b.plays-a.plays);
}

// Preserve actual calendar spacing and explicit zero-activity gaps without allocating
// every date in a potentially very long custom date range.
export function trendPoints(days,from,to){
  const active=days.map(row=>({...row,time:Date.parse(row.label+'T00:00:00Z')})).filter(r=>Number.isFinite(r.time)).sort((a,b)=>a.time-b.time);
  const start=from?Date.parse(from+'T00:00:00Z'):active[0]?.time;
  const end=to?Date.parse(to+'T00:00:00Z'):active.at(-1)?.time;
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return [];
  const points=[];
  const zero=time=>({label:date(time),time,plays:0,listeners:0,seconds:0,downloads:0});
  let previous=start-dayMs;
  for(const row of active){
    if(row.time<start||row.time>end)continue;
    if(row.time-previous>dayMs){
      points.push(zero(previous+dayMs));
      if(row.time-previous>2*dayMs)points.push(zero(row.time-dayMs));
    }
    points.push(row);previous=row.time;
  }
  if(previous<end){
    points.push(zero(previous+dayMs));
    if(previous+dayMs<end)points.push(zero(end));
  }
  return points;
}

function trendChart(days,from,to,metric){
  if(!days.length)return '<p class="analytics-empty">No activity in this date range.</p>';
  const points=trendPoints(days,from,to);
  if(!points.length)return '<p class="analytics-empty">No activity in this date range.</p>';
  const {label,value}=metrics[metric];
  const width=480,height=210,left=48,right=16,top=20,bottom=35;
  const start=points[0].time,end=points.at(-1).time;
  const peak=Math.max(0,...points.map(value));
  const step=Math.max(1,10**Math.floor(Math.log10(Math.max(peak,1)/4)));
  const ceiling=Math.max(4,Math.ceil(peak/(step*4))*step*4);
  const x=t=>start===end?(left+width-right)/2:left+(t-start)/(end-start)*(width-left-right);
  const y=v=>height-bottom-v/ceiling*(height-top-bottom);
  const path=points.map((r,i)=>(i?'L':'M')+x(r.time)+' '+y(value(r))).join(' ');
  const area=path+' L'+x(end)+' '+y(0)+' L'+x(start)+' '+y(0)+' Z';
  // Pick whole UTC days for the axis; never label an interpolated partial date.
  const span=Math.round((end-start)/dayMs),count=Math.min(5,span+1);
  const dates=Array.from({length:count},(_,i)=>start+(count===1?0:Math.round(span*i/(count-1)))*dayMs);
  return '<div class="analytics-svg-wrap"><svg class="analytics-trend" viewBox="0 0 '+width+' '+height+'" role="img" aria-label="'+esc(label+' by date in UTC; daily data table follows')+'">'+
    [0,1,2,3,4].map(i=>{const v=ceiling*i/4;return '<line class="analytics-gridline" x1="'+left+'" x2="'+(width-right)+'" y1="'+y(v)+'" y2="'+y(v)+'"/><text x="'+(left-8)+'" y="'+(y(v)+4)+'" text-anchor="end">'+esc(number(v))+'</text>';}).join('')+
    '<path class="analytics-area" d="'+area+'"/><path class="analytics-line" d="'+path+'"/>'+
    (points.length<=90?points.map(r=>'<circle class="analytics-point" cx="'+x(r.time)+'" cy="'+y(value(r))+'" r="3"><title>'+esc(fullDate(r.time)+': '+number(value(r))+' '+label.toLowerCase())+'</title></circle>').join(''):'')+
    dates.map((t,i)=>'<text x="'+x(t)+'" y="'+(height-13)+'" text-anchor="'+(count===1?'middle':i===0?'start':i===count-1?'end':'middle')+'">'+esc(shortDate(t))+'</text>').join('')+'</svg></div>';
}

function ranking(title,rows,metric){
  const {value,label}=metrics[metric];
  const ranked=[...rows].filter(r=>value(r)>0).sort((a,b)=>value(b)-value(a)).slice(0,8);
  const max=ranked.length?value(ranked[0]):1;
  return '<section class="analytics-card"><h3>'+esc(title)+'</h3><p class="muted analytics-caption">Top '+ranked.length+' by '+esc(label.toLowerCase())+'</p>'+
    (ranked.length?'<ol class="analytics-rank">'+ranked.map(row=>'<li><div><span>'+esc(row.label||'No series')+'</span><strong>'+esc(number(value(row)))+'</strong></div><div class="analytics-track"><span style="width:'+value(row)/max*100+'%"></span></div></li>').join('')+'</ol>':'<p class="analytics-empty">No activity for this metric.</p>')+'</section>';
}

function completionChart(s){
  const plays=s.plays||0,completed=s.completed||0,percentage=plays?Math.min(100,Math.max(0,completed/plays*100)):0;
  return '<section class="analytics-card"><h3>Playback completion</h3><div class="analytics-donut" role="img" aria-label="'+esc(plays?rate(s)+' completed':'No qualified plays')+'" style="--completion:'+percentage+'%"><div><strong>'+esc(rate(s))+'</strong><small>completed</small></div></div><div class="analytics-legend"><span><i class="analytics-swatch"></i>Completed <strong>'+esc(number(completed))+'</strong></span><span><i class="analytics-swatch remainder"></i>Not completed <strong>'+esc(number(Math.max(0,plays-completed)))+'</strong></span></div><p class="muted analytics-caption">Completion means at least 90% played.</p></section>';
}
function formatChart(sources){
  const rows=formatBreakdown(sources),total=rows.reduce((n,r)=>n+r.plays,0);
  const colors={Audio:'#3978c6',Video:'#258875',YouTube:'#ce7543'};
  return '<section class="analytics-card"><h3>Playback by format</h3><p class="muted analytics-caption">Share of qualified plays</p>'+
    (total?'<div class="analytics-format-bar" role="img" aria-label="'+esc(rows.map(r=>r.label+': '+number(r.plays)+' plays').join(', '))+'">'+rows.filter(r=>r.plays).map(r=>'<span style="width:'+r.plays/total*100+'%;background:'+(colors[r.label]||'#777')+'"></span>').join('')+'</div>':'<p class="analytics-empty">No qualified plays in this range.</p>')+
    '<div class="analytics-legend">'+rows.map(r=>'<span><i class="analytics-swatch" style="background:'+(colors[r.label]||'#777')+'"></i>'+esc(r.label)+' <strong>'+esc(number(r.plays))+' · '+(total?Math.round(r.plays/total*100):0)+'%</strong></span>').join('')+'</div>'+
    (rows.length?'<div class="analytics-format-detail">'+rows.map(r=>'<p><strong>'+esc(r.label)+'</strong><span>'+esc(minutes(r.seconds))+' min · '+esc(number(r.downloads))+' downloads</span></p>').join('')+'</div>':'')+'</section>';
}
function table(title,rows,first='Name'){
  return '<section class="analytics-card analytics-data"><h3>'+esc(title)+'</h3>'+(rows.length?'<div class="analytics-table-scroll" tabindex="0" aria-label="'+esc(title)+' table"><table class="analytics-table"><thead><tr>'+[first,'Plays','Unique browsers','Minutes','Completion','Downloads'].map(v=>'<th scope="col">'+esc(v)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr><th scope="row">'+esc(row.label||'No series')+(row.source?' <small>('+esc(row.source)+')</small>':'')+'</th>'+[number(row.plays),number(row.listeners),minutes(row.seconds),rate(row),number(row.downloads)].map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':'<p class="muted">No activity in this range.</p>')+'</section>';
}

export function bindMediaAnalytics(node){
  node.innerHTML='<h2>Media analytics</h2><p class="muted">Qualified plays start after 10 seconds of actual playback or half the recording duration, whichever comes first. Completion means at least 90% of the recording was played. Unique listeners are estimated by browser, not account. Dates use UTC; offline activity appears after syncing.</p>'+
    '<form class="stack"><label class="field">Date range<select name="range"><option value="1">Today</option><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="all">All time</option><option value="custom">Custom dates</option></select></label><div class="form-grid" data-dates hidden><label class="field">From<input type="date" name="from"></label><label class="field">Through<input type="date" name="to"></label></div><div class="form-actions"><button class="button primary">Refresh</button><a class="button outline" data-export>Export CSV</a></div></form><p role="status"></p><div class="analytics-dashboard" data-results></div>';
  const form=node.querySelector('form'),status=node.querySelector('[role=status]'),results=node.querySelector('[data-results]'),exportLink=node.querySelector('[data-export]');
  let revision=0,metric='plays';
  async function load(){
    const version=++revision,range=form.elements.range.value,params=new URLSearchParams();
    const custom=range==='custom';
    node.querySelector('[data-dates]').hidden=!custom;
    exportLink.removeAttribute('href');
    results.replaceChildren();
    if(range!=='all'){
      const from=custom?form.elements.from.value:date(Date.now()-(Number(range)-1)*dayMs);
      const to=custom?form.elements.to.value:date(Date.now());
      if(!from||!to||from>to){status.textContent='Choose a valid date range.';return;}
      params.set('from',from);params.set('to',to);
    }
    status.textContent='Loading analytics…';
    try{
      const report=await api('admin/media-analytics?'+params);
      if(version!==revision)return;
      const s=report.summary;
      const kpis=[['Qualified plays',number(s.plays),'play'],['Unique browsers',number(s.listeners),'people'],['Minutes played',minutes(s.seconds),'time'],['Completion rate',rate(s),'completion'],['Downloads',number(s.downloads),'download']];
      results.innerHTML='<div class="analytics-kpis">'+kpis.map(([label,value,kind])=>'<div class="analytics-kpi" data-kind="'+kind+'"><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong></div>').join('')+'</div>'+
        '<section class="analytics-card"><div class="analytics-chart-head"><div><h3>Audience &amp; activity over time</h3><p class="muted analytics-caption">Daily activity · UTC</p></div><label class="field">Chart metric<select data-metric>'+Object.entries(metrics).map(([key,m])=>'<option value="'+key+'"'+(key===metric?' selected':'')+'>'+esc(m.label)+'</option>').join('')+'</select></label></div><div data-trend></div><p class="muted analytics-caption">Daily unique browser counts are not additive across dates.</p></section>'+
        '<div class="analytics-grid">'+completionChart(s)+formatChart(report.sources)+'</div>'+
        '<div data-rankings class="analytics-grid"></div>'+
        '<p class="muted analytics-caption">Collections can overlap; a recording may contribute to more than one collection.</p>'+
        table('Daily activity (UTC)',[...report.days].reverse(),'Date')+table('Recordings',report.recordings)+table('Recording playback by format',report.sources)+table('Series',report.series)+table('Collections',report.collections);
      function draw(){
        results.querySelector('[data-trend]').innerHTML=trendChart(report.days,params.get('from'),params.get('to'),metric);
        results.querySelector('[data-rankings]').innerHTML=ranking('Top recordings',report.recordings,metric)+ranking('Top series',report.series,metric)+ranking('Top collections',report.collections,metric);
      }
      results.querySelector('[data-metric]').onchange=e=>{metric=e.target.value;draw();};
      draw();
      params.set('format','csv');exportLink.href='/api/admin/media-analytics?'+params;
      status.textContent='';
    }catch(error){if(version===revision)status.textContent=error.message;}
  }
  form.onsubmit=e=>{e.preventDefault();void load();};
  form.elements.range.onchange=()=>void load();
  return load;
}
