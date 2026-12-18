import {RequestError} from './common.js';
import {groupId,json,payload} from './http.js';
import {isStaff,requireManagement,staffRoleKeys} from './roles.js';
import {budgetAmount,budgetBulkFields,budgetCalculations,maxBudgetBulkLines,maxBudgetTeamSize} from '../public/finance-budget-calc.js';

const statement=(db,sql,...args)=>db.prepare(sql).bind(...args);
const all=async(db,sql)=>(await db.prepare(sql).all()).results;
const fail=(message,status=400)=>{throw new RequestError(message,status);};
const columns=['kind','area','category','title','account_code','period','quarter','unit_cents','quantity','amount_cents','notes','project_ids','event_ids','calculation','student_count','student_unit_cents'];
async function readSettings(db){
  const {team_size,revision,use_roster,roster_size}=await statement(db,`SELECT team_size,revision,use_roster,
    (SELECT count(DISTINCT user_id) FROM application_roles WHERE role IN (?,?,?)) AS roster_size
    FROM finance_budget_settings WHERE id=1`,...staffRoleKeys).first();
  return {team_size:use_roster?roster_size:team_size,revision,use_roster:Boolean(use_roster),roster_size};
}
const record=(row,staff,teamSize)=>row&&({
  ...row,amount_cents:budgetAmount(row,teamSize),
  project_ids:staff?JSON.parse(row.project_ids):[],event_ids:JSON.parse(row.event_ids)
});
const projectQuery=`SELECT p.id,p.title,y.name AS context,p.start_date FROM staff_coord_projects p
  JOIN staff_coord_years y ON p.year_id=y.id WHERE p.archived_at IS NULL ORDER BY p.title COLLATE NOCASE,y.start_date DESC`;
const eventQuery=`SELECT id,title,starts FROM hub_events WHERE published=1 AND archived_at IS NULL ORDER BY starts DESC`;

function cleanText(value,max,label,required=false){
  const clean=typeof value==='string'?value.trim():'';
  if(clean.length>max||(required&&!clean))fail(`Enter a valid ${label} (up to ${max} characters).`);
  return clean;
}
function integer(value,max,label,optional=false,min=0){
  if(optional&&value==null)return null;
  if(!Number.isSafeInteger(value)||value<min||value>max)fail(`Enter a valid ${label}.`);
  return value;
}
function ids(value,available,label,retained=[]){
  if(value===undefined)return JSON.stringify(retained);
  if(!Array.isArray(value)||value.length>12||
    value.some(id=>typeof id!=='string'||!groupId.test(id)||(!available.has(id)&&!retained.includes(id))))
    fail(`Choose up to 12 available ${label}.`);
  return JSON.stringify([...new Set(value)]);
}
function sourceURL(value){
  if(typeof value!=='string'||value.length>500)fail('Each imported line needs its source link.');
  let url;
  try{url=new URL(value);}catch{fail('Enter a valid source link.');}
  if(url.protocol!=='https:'||url.username||url.password)fail('Use an HTTPS source link without credentials.');
  return url.href;
}
function fields(body,links,current){
  if(!body||typeof body!=='object')fail('Enter budget line details.');
  if(!['expense','offset'].includes(body.kind))fail('Choose expense or revenue offset.');
  const code=cleanText(body.account_code,16,'account code');
  if(code&&!/^[A-Za-z0-9-]+$/.test(code))fail('Use letters, numbers, or hyphens in the account code.');
  const calculation=body.calculation??current?.calculation??'fixed';
  if(!budgetCalculations.some(([mode])=>mode===calculation))fail('Choose a calculation method.');
  const studentBased=calculation==='students'||calculation==='mixed';
  const unit_cents=calculation==='students'?null:integer(body.unit_cents,1000000000,'unit cost',calculation==='fixed');
  const quantity=['team','students'].includes(calculation)?null:integer(body.quantity,1000000,'quantity',calculation!=='custom');
  const student_count=studentBased?integer(body.student_count,1000000,'student count'):null;
  const student_unit_cents=studentBased?integer(body.student_unit_cents,1000000000,'cost per student'):null;
  const amount_cents=calculation==='fixed'?integer(body.amount_cents,1000000000,'amount'):0;
  return {
    kind:body.kind,area:cleanText(body.area,80,'work area',true),category:cleanText(body.category,120,'category',true),
    title:cleanText(body.title,180,'title',true),account_code:code,period:cleanText(body.period,60,'season'),
    quarter:integer(body.quarter,4,'quarter',true,1),unit_cents,quantity,amount_cents,
    notes:cleanText(body.notes,2000,'notes'),
    project_ids:links.projects?ids(body.project_ids,links.projects,'planning projects',JSON.parse(current?.project_ids??'[]')):current?.project_ids??'[]',
    event_ids:ids(body.event_ids,links.events,'published events',JSON.parse(current?.event_ids??'[]')),calculation,student_count,student_unit_cents
  };
}
async function linkChoices(db,staff){
  const [projects,events]=await Promise.all([staff?all(db,projectQuery):null,all(db,eventQuery)]);
  return {projects,events};
}
function linkSets({projects,events}){
  return {projects:projects&&new Set(projects.map(row=>row.id)),events:new Set(events.map(row=>row.id))};
}

const bulkKeys=new Set(budgetBulkFields.map(([key])=>key));
const fieldModes={
  unit_cents:['fixed','team','custom','mixed'],quantity:['fixed','custom','mixed'],
  student_count:['students','mixed'],student_unit_cents:['students','mixed'],amount_cents:['fixed']
};
async function bulkEdit(request,db,identity,staff){
  const {lines,changes}=await payload(request,40000);
  if(!Array.isArray(lines)||!lines.length||lines.length>maxBudgetBulkLines||
    lines.some(line=>typeof line?.id!=='string'||!groupId.test(line.id)||!Number.isSafeInteger(line.revision)||line.revision<1))
    fail(`Select up to ${maxBudgetBulkLines} active budget lines.`);
  const revisions=new Map(lines.map(line=>[line.id,line.revision]));
  if(revisions.size!==lines.length)fail('Select each budget line once.');
  if(!changes||typeof changes!=='object'||Array.isArray(changes)||!Object.keys(changes).length||
    Object.keys(changes).some(key=>!bulkKeys.has(key)))fail('Choose fields to update.');
  const selection=JSON.stringify([...revisions.keys()]);
  const read=async()=>(await statement(db,'SELECT * FROM finance_budget_lines WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid',selection).all()).results;
  const conflict=()=>json({error:'Some selected lines changed or were archived. Review the current lines and try again.'},409);
  const rows=await read();
  if(rows.length!==revisions.size||rows.some(row=>row.archived_at||row.revision!==revisions.get(row.id)))return conflict();
  const {team_size}=await readSettings(db);
  const prepared=rows.map(row=>{
    const input={...row,amount_cents:budgetAmount(row,team_size),...changes,project_ids:undefined,event_ids:undefined};
    for(const key of Object.keys(changes)){
      if(fieldModes[key]&&!fieldModes[key].includes(input.calculation)){
        const label=budgetBulkFields.find(([field])=>field===key)[1];
        fail(`${label} does not apply to the calculation used by “${row.title}”.`);
      }
    }
    try{
      return {id:row.id,revision:row.revision,...fields(input,{projects:null},row)};
    }catch(error){
      if(error instanceof RequestError)fail(`${row.title}: ${error.message}`);
      throw error;
    }
  });
  const editable=columns.filter(key=>!['title','project_ids','event_ids'].includes(key));
  const result=await statement(db,`WITH proposed AS MATERIALIZED (
      SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.revision') AS revision,value FROM json_each(?)
    ), ready AS MATERIALIZED (
      SELECT count(*)=(SELECT count(*) FROM proposed) AS ok
      FROM finance_budget_lines l JOIN proposed p ON l.id=p.id AND l.revision=p.revision
      WHERE l.archived_at IS NULL
    )
    UPDATE finance_budget_lines SET (${editable.join(',')})=(
      SELECT ${editable.map(key=>`json_extract(value,'$.${key}')`).join(',')} FROM proposed WHERE id=finance_budget_lines.id
    ),updated_by=?,updated_at=?,revision=revision+1
    WHERE id IN (SELECT id FROM proposed) AND (SELECT ok FROM ready)`,JSON.stringify(prepared),identity.userId,Date.now()).run();
  if(result.meta.changes!==rows.length)return conflict();
  const settings=await readSettings(db);
  return json({settings,rows:(await read()).map(row=>record(row,staff,settings.team_size))});
}

export async function financeBudgetRoute(request,db,identity){
  requireManagement(identity,'finance');
  const pieces=new URL(request.url).pathname.split('/').slice(4);
  const [id]=pieces,method=request.method,staff=isStaff(identity);
  if(pieces.length>1)fail('Budget page not found.',404);
  const read=key=>statement(db,'SELECT * FROM finance_budget_lines WHERE id=?',key).first();
  const present=async row=>{
    const settings=await readSettings(db);
    return {...record(row,staff,settings.team_size),budget_settings:settings};
  };
  if(method==='GET'&&!id){
    const [rows,choices,settings]=await Promise.all([
      all(db,'SELECT * FROM finance_budget_lines ORDER BY rowid'),linkChoices(db,staff),readSettings(db)
    ]);
    return json({rows:rows.map(row=>record(row,staff,settings.team_size)),...choices,settings});
  }
  if(method==='PUT'&&id==='settings'){
    const body=await payload(request);
    if(body.use_roster!==undefined&&typeof body.use_roster!=='boolean')fail('Choose a team size source.');
    const useRoster=body.use_roster===true;
    const size=useRoster?null:integer(body.team_size,maxBudgetTeamSize,'team size',false,1);
    const revision=integer(body.revision,Number.MAX_SAFE_INTEGER,'revision',false,1);
    const result=await statement(db,`UPDATE finance_budget_settings SET team_size=COALESCE(?,team_size),use_roster=?,revision=revision+1,updated_by=?,updated_at=?
      WHERE id=1 AND revision=?`,size,Number(useRoster),identity.userId,Date.now(),revision).run();
    const settings=await readSettings(db);
    if(!result.meta.changes)return json({error:'The team size changed. Review the current value before saving again.',current:settings},409);
    return json(settings);
  }
  if(method==='PUT'&&id==='bulk')return bulkEdit(request,db,identity,staff);
  if(method==='POST'&&id==='import'){
    const {rows}=await payload(request,512000);
    if(!Array.isArray(rows)||rows.length<1||rows.length>250)fail('Choose a file with 1 to 250 budget lines.');
    const links=linkSets(await linkChoices(db,staff));
    const prepared=rows.map(row=>{
      const source_url=sourceURL(row?.source_url);
      // Source imports can carry links to records that exist only in another environment.
      const project_ids=(Array.isArray(row.project_ids)?row.project_ids:[]).filter(id=>links.projects?.has(id));
      const event_ids=(Array.isArray(row.event_ids)?row.event_ids:[]).filter(id=>links.events.has(id));
      return {id:crypto.randomUUID(),source_url,...fields({...row,project_ids,event_ids,calculation:'fixed'},links)};
    });
    if(new Set(prepared.map(row=>row.source_url)).size!==rows.length)fail('Each line in a budget import must have a distinct source link.');
    const result=await statement(db,`INSERT INTO finance_budget_lines (id,source_url,${columns.join(',')},updated_by,updated_at)
      SELECT json_extract(value,'$.id'),json_extract(value,'$.source_url'),${columns.map(c=>`json_extract(value,'$.${c}')`).join(',')},?,?
      FROM json_each(?) WHERE true ON CONFLICT(source_url) DO NOTHING`,identity.userId,Date.now(),JSON.stringify(prepared)).run();
    return json({added:result.meta.changes,skipped:rows.length-result.meta.changes,
      unresolvedLinks:prepared.reduce((n,row,i)=>n+['project_ids','event_ids'].reduce((count,key)=>
        count+(Array.isArray(rows[i][key])?new Set(rows[i][key]).size-JSON.parse(row[key]).length:0),0),0)},201);
  }
  if(method==='POST'&&!id){
    const body=await payload(request,16000),links=linkSets(await linkChoices(db,staff));
    const values=fields(body,links),key=crypto.randomUUID();
    await statement(db,`INSERT INTO finance_budget_lines (id,${columns.join(',')},updated_by,updated_at)
      VALUES (?,?,${columns.map(()=>'?').join(',')},?)`,key,...Object.values(values),identity.userId,Date.now()).run();
    return json(await present(await read(key)),201);
  }
  if(!groupId.test(id??'')||method!=='PUT')fail('Budget page not found.',404);
  const current=await read(id);
  if(!current)fail('Budget line not found.',404);
  const body=await payload(request,16000),revision=integer(body.revision,Number.MAX_SAFE_INTEGER,'revision',false,1);
  const conflict=async row=>json({error:'This line changed. Review the current line before applying your edits.',current:await present(row)},409);
  if(current.revision!==revision)return conflict(current);
  let values;
  if(typeof body.archived==='boolean')values={archived_at:body.archived?Date.now():null};
  else{
    if(current.archived_at)fail('Restore this line before editing.',409);
    values=fields(body,linkSets(await linkChoices(db,staff)),current);
  }
  const result=await statement(db,`UPDATE finance_budget_lines SET ${Object.keys(values).map(c=>c+'=?').join(',')},
    revision=revision+1,updated_by=?,updated_at=? WHERE id=? AND revision=?`,...Object.values(values),identity.userId,Date.now(),id,revision).run();
  const latest=await read(id);
  return result.meta.changes?json(await present(latest)):conflict(latest);
}
