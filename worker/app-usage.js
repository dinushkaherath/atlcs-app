import {usagePages,usageLabel} from '../public/usage-pages.js';
import {csvRows} from '../public/csv.js';
import {json,payload,groupId} from './http.js';
import {RequestError} from './common.js';
import {digest} from './identity-crypto.js';
import {communityLimit} from './rate-limits.js';
import {requireManagement} from './roles.js';

export async function recordUsage(request,db){
  const {device,events}=await payload(request,12000);
  if(typeof device!=='string'||!groupId.test(device)||!Array.isArray(events)||!events.length||events.length>40)
    throw new RequestError('Invalid usage batch.');
  const now=Date.now();
  for(const event of events){
    if(!event||!groupId.test(event.id)||!usagePages.has(event.page)||
      !['visit','shown','opened','completed'].includes(event.action)||(event.action==='completed'&&event.page!=='rsvp')||
      !Number.isSafeInteger(event.time)||event.time<0||event.time>now+300000)throw new RequestError('Invalid usage event.');
  }
  const visitor=await digest('acs-app-usage:'+device);
  if(request.headers.get('CF-Connecting-IP'))await communityLimit(request,db,visitor,'app-usage',300,1000);
  const insert=db.prepare('INSERT INTO app_usage(id,visitor,day,page,action) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING');
  await db.batch(events.map(e=>insert.bind(e.id,visitor,new Date(e.time).toISOString().slice(0,10),e.page,e.action)));
  return json({ok:true});
}

export async function usageReport(request,db,identity){
  requireManagement(identity);
  const params=new URL(request.url).searchParams;
  const days=Number(params.get('days')??30);
  if(![7,30,90].includes(days))throw new RequestError('Choose a supported reporting period.');
  const from=new Date(Date.now()-(days-1)*86400000).toISOString().slice(0,10);
  const {results}=await db.prepare(`WITH browsers AS (
    SELECT page,visitor,SUM(action='visit') visits,COUNT(DISTINCT CASE WHEN action='visit' THEN day END) days,
    SUM(action='shown') shown,SUM(action='opened') opened,SUM(action='completed') completed
    FROM app_usage WHERE day>=? GROUP BY page,visitor)
    SELECT page,SUM(visits) visits,SUM(visits>0) browsers,SUM(days>1) AS "returning",
    SUM(shown) shown,SUM(opened) opened,SUM(completed) completed FROM browsers GROUP BY page`).bind(from).all();
  const metrics=['visits','browsers','returning','shown','opened','completed'];
  const rows=Array.from(usagePages,([page,group])=>{
    const result=results.find(r=>r.page===page);
    return {group,label:usageLabel(page),...Object.fromEntries(metrics.map(k=>[k,result?.[k]??0]))};
  });
  if(params.get('format')==='csv')return new Response(csvRows([['Section','Page','Visits','Browsers','Returning browsers','Shortcut views','Shortcut clicks','Completions'],...rows.map(r=>[r.group,r.label,...metrics.map(k=>r[k])])]),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="acs-app-usage.csv"','Cache-Control':'private, no-store'}});
  return json({from,rows});
}
