import {calendarText} from '../public/event-calendar.js';
import {paidEventQuoteRoute} from './paid-event-pricing.js';
import {eventPaymentColumns,eventPaymentSettings,eventRegistrationStatus,startPaidRegistration,eventPaymentReview,eventPaymentAction,paidRegistrationReceipt} from './paid-events.js';
import {stripeSandboxEnabled,acceptsNewPayments} from './stripe-payments.js';
import { RequestError } from './common.js';
import { json,short,groupId,payload } from './http.js';
import { canManage,requireManagement } from './roles.js';
import { validateMediaHeader } from './upload-validation.js';
import { digest } from './identity-crypto.js';
import { hasCustomChoices,rsvpChoices,rsvpFieldTypes,rsvpOtherLimit } from '../public/event-rsvp-fields.js';
import { eventAttendanceImportRoute,eventAttendanceRoute,eventSeriesStatsRoute } from './event-attendance.js';
import { eventHeadcountRoute } from './event-headcount.js';

const graphicLimit=256*1024;
const eventPayloadLimit=Math.ceil(graphicLimit/3)*4+100000;

async function eventGraphic(value) {
  if (value===undefined||value===null) return value;
  const image=typeof value==='string'&&/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!image) throw new RequestError('Choose a JPEG, PNG or WebP graphic.');
  const [,mime,encoded]=image;
  let bytes;
  try {bytes=Uint8Array.from(atob(encoded),letter=>letter.charCodeAt(0));}
  catch {throw new RequestError('This event graphic could not be read.');}
  if (bytes.length>graphicLimit) throw new RequestError('The prepared graphic must be 256 KB or smaller.',413);
  await validateMediaHeader(new Blob([bytes],{type:mime}));
  return {id:crypto.randomUUID(),mime,encoded};
}

async function eventGraphicResponse(request,db,identity,id) {
  if (!groupId.test(id)) throw new RequestError('Event graphic not found.',404);
  const image=await db.prepare(`SELECT mime,image_base64,
      EXISTS (SELECT 1 FROM hub_events WHERE graphic_id=g.id AND published=1 AND archived_at IS NULL) AS published
    FROM event_graphics g WHERE id=?`).bind(id).first();
  if (!image||(!image.published&&!canManage(identity,'events'))) throw new RequestError('Event graphic not found.',404);
  const bytes=request.method==='HEAD'?null:Uint8Array.from(atob(image.image_base64),letter=>letter.charCodeAt(0));
  return new Response(bytes,{headers:{
    'Content-Type':image.mime,'Cache-Control':'private, no-store',
    'Content-Security-Policy':"default-src 'none'"
  }});
}

function eventInput(body,now) {
  const title=short(body.title,120),starts=Number(body.starts);
  if (!title||!Number.isSafeInteger(starts)||starts<0||starts>now+315360000000) {
    throw new RequestError('Enter a title and valid event date.');
  }
  return {title,starts,location:short(body.location,200),details:short(body.details,2000),
    category:body.category===undefined?null:short(body.category,60),
    audience:body.audience===undefined?null:short(body.audience,60)};
}

function eventEnd(ends,starts,now) {
  if (ends==null) return null;
  if (!Number.isSafeInteger(ends)||ends<=starts||ends>now+315360000000) {
    throw new RequestError('Choose an end date and time after the start.');
  }
  return ends;
}

function eventRsvpDeadline(value,now) {
  if (value===undefined||value===null) return null;
  if (!Number.isSafeInteger(value)||value<0||value>now+315360000000) {
    throw new RequestError('Choose a valid RSVP deadline.');
  }
  return value;
}

function eventTitlePreference(value) {
  if (value===undefined) return null;
  if (typeof value!=='boolean') throw new RequestError('Choose whether to hide the event title.');
  return Number(value);
}

function eventArtwork({graphic_id,graphic_alt,hide_list_title,...event}) {
  return {...event,hideListTitle:Boolean(hide_list_title),
    ...(graphic_id?{graphic:'/api/events/graphics/'+graphic_id,graphicAlt:graphic_alt}:{})};
}

const eventTrashRetention=30*86400000;
export async function pruneEventTrash(db,now=Date.now()){
  await db.prepare("DELETE FROM hub_events WHERE id IN (SELECT id FROM hub_events WHERE trashed_at<=? AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=hub_events.id) ORDER BY trashed_at,id LIMIT 50)").bind(Math.floor(now/1000)*1000-eventTrashRetention).run();
}

function eventCardData({going,notGoing,checkedIn,archived_at,trashed_at,rsvp_questions,rsvp_deadline,response,...row},manage=false) {
  const questions=JSON.parse(rsvp_questions);
  return {...eventArtwork(row),response:response==='ride'?'going':response,hasRsvpForm:questions.length>0,rsvpDeadline:rsvp_deadline,
    ...(manage?{going,notGoing,checkedIn,archivedAt:archived_at,trashedAt:trashed_at,rsvpQuestions:questions}:{})};
}

function rsvpQuestions(value) {
  if (!Array.isArray(value)||value.length>10) throw new RequestError('Add up to 10 RSVP questions.');
  const seen=new Set();
  return value.map(question=>{
    const {id,label,type,required,options,allowOther}=question??{};
    if (typeof id!=='string'||!groupId.test(id)||seen.has(id)||typeof label!=='string'||!label.trim()||
        label.trim().length>160||typeof type!=='string'||!Object.hasOwn(rsvpFieldTypes,type)||typeof required!=='boolean') {
      throw new RequestError('Enter a valid label and answer type for each RSVP question.');
    }
    seen.add(id);
    const field={id,label:label.trim(),type,required};
    if (allowOther!==undefined&&(typeof allowOther!=='boolean'||(allowOther&&type!=='multiple_choice'))) {
      throw new RequestError('The Other option is available for multiple-choice questions.');
    }
    if (hasCustomChoices(type)) {
      const minimum=allowOther?1:2;
      if (!Array.isArray(options)||options.length<minimum||options.length>12||
          options.some(value=>typeof value!=='string'||!value.trim()||value.trim().length>100)) {
        throw new RequestError('Enter '+minimum+' to 12 options of up to 100 characters for each choice question.');
      }
      field.options=options.map(value=>value.trim());
      if (new Set(field.options).size!==field.options.length) throw new RequestError('Choice options must be unique.');
    }
    if (allowOther) field.allowOther=true;
    return field;
  });
}

const answerFormats={
  phone:value=>/^\+?[\d() .-]+(?:\s*(?:ext\.?|x)\s*\d+)?$/i.test(value)&&value.replace(/\D/g,'').length>=5,
  email:value=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
  number:value=>/^\d+$/.test(value),
  date:value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&value.slice(0,4)!=='0000'&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value
};

function rsvpAnswer(field,value) {
  const {label,type,required}=field;
  const choices=rsvpChoices(field);
  const invalid=()=>new RequestError('Enter a valid answer for: '+label);
  const missing=()=>new RequestError('Answer this required question: '+label);
  if (type==='multiple_choice'&&field.allowOther&&value&&typeof value==='object'&&!Array.isArray(value)) {
    const other=typeof value.other==='string'?value.other.trim():'';
    if (!other||other.length>rsvpOtherLimit||/[\r\n]/.test(other)) {
      throw new RequestError('Enter an Other answer of up to '+rsvpOtherLimit+' characters for: '+label);
    }
    return {other};
  }
  if (type==='multiple_select') {
    const selected=value??[];
    if (!Array.isArray(selected)||selected.length>choices.length||
        selected.some(option=>!choices.includes(option))||new Set(selected).size!==selected.length) throw invalid();
    if (required&&!selected.length) throw missing();
    return choices.filter(option=>selected.includes(option));
  }
  const answer=value??'';
  if (typeof answer!=='string'||answer.trim().length>(type==='paragraph'?1000:250)) throw invalid();
  const trimmed=answer.trim();
  if (required&&!trimmed) throw missing();
  if (trimmed&&((choices&&!choices.includes(trimmed))||(answerFormats[type]&&!answerFormats[type](trimmed)))) throw invalid();
  return trimmed;
}

// Check the database clock inside each write in case the cutoff passes while the request is in flight.
const rsvpOpenSQL="(rsvp_deadline IS NULL OR rsvp_deadline>strftime('%s','now')*1000+CAST(substr(strftime('%f','now'),4) AS INTEGER))";

async function openRsvp(db,id) {
  const row=await db.prepare(`SELECT rsvp_questions,${rsvpOpenSQL} AS open FROM hub_events WHERE id=? AND published=1 AND archived_at IS NULL`).bind(id).first();
  if (!row) throw new RequestError('Event not found.',404);
  if (!row.open) throw new RequestError('The RSVP deadline has passed.',409);
  return row;
}

async function writeRsvp(request,env,identity,id) {
  const db=env.DB;
  if(await db.prepare('SELECT 1 FROM paid_event_settings WHERE event_id=?').bind(id).first()) throw new RequestError('Use paid registration for this event.',409);
  const row=await openRsvp(db,id);
  const data=await payload(request,70000);
  if (data.response==='none') {
    const result=await db.prepare(`DELETE FROM hub_event_rsvps WHERE event_id=? AND user_id=?
      AND EXISTS(SELECT 1 FROM hub_events WHERE id=? AND published=1 AND archived_at IS NULL AND ${rsvpOpenSQL})`).bind(id,identity.userId,id).run();
    if (!result.meta.changes) await openRsvp(db,id);
    return json({ok:true});
  }
  if (!['going','ride','not_going'].includes(data.response)) throw new RequestError('Invalid RSVP.');
  const questions=data.response==='not_going'?[]:JSON.parse(row.rsvp_questions);
  if (questions.length&&!identity.email) throw new RequestError('Sign in to complete this RSVP form.',401);
  if ((questions.length||data.formVersion!==undefined)&&data.formVersion!==await digest(row.rsvp_questions)) {
    throw new RequestError('The RSVP form changed. Open it again to review the current questions.',409);
  }
  const input=data.answers??{};
  if (typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!questions.some(q=>q.id===key))) {
    throw new RequestError('Use the questions in the RSVP form.');
  }
  const answers=questions.map(field=>({id:field.id,label:field.label,answer:rsvpAnswer(field,input[field.id])}));
  const result=await db.prepare(`INSERT INTO hub_event_rsvps (event_id,user_id,response,answers,updated_at)
    SELECT id,?,?,?,? FROM hub_events WHERE id=? AND published=1 AND archived_at IS NULL AND rsvp_questions=? AND ${rsvpOpenSQL} AND NOT EXISTS(SELECT 1 FROM paid_event_settings WHERE event_id=hub_events.id)
    ON CONFLICT(event_id,user_id) DO UPDATE SET response=excluded.response,
      answers=CASE WHEN excluded.answers='[]' THEN hub_event_rsvps.answers ELSE excluded.answers END,updated_at=excluded.updated_at`)
    .bind(identity.userId,data.response,JSON.stringify(answers),Date.now(),id,row.rsvp_questions).run();
  if (!result.meta.changes) {
    await openRsvp(db,id);
    throw new RequestError('The event changed. Refresh the event and try again.',409);
  }
  return json({ok:true});
}

export async function eventRoute(request,env,ctx,identity,handle,id,action) {
  const {userId:user}=identity;
  const db=env.DB;
  const {method}=request;
  if(action==='calendar.ics'&&method==='GET'){
    const event=await db.prepare('SELECT id,title,starts,ends,location,details FROM hub_events WHERE id=? AND published=1 AND archived_at IS NULL').bind(id).first();
    if(!event)throw new RequestError('Event unavailable.',404);
    return new Response(calendarText(event),{headers:{'Content-Type':'text/calendar; charset=utf-8','Content-Disposition':'attachment; filename="acs-event.ics"','Cache-Control':'no-store'}});
  }
  if (id==='graphics'&&action&&['GET','HEAD'].includes(method)) return eventGraphicResponse(request,db,identity,action);
  if (!id&&method==='GET') {
    const manage=canManage(identity,'events');
    const query=new URL(request.url).searchParams;
    const view=query.get('view');
    if (view==='home') {
      const now=Date.now();
      const {results}=await db.prepare(`WITH upcoming AS (
        SELECT e.id,e.title,e.starts,e.ends,e.location,e.details,e.series_id,e.rsvp_deadline AS rsvpDeadline,
          e.graphic_id,e.graphic_alt,e.hide_list_title,
          EXISTS (SELECT 1 FROM home_featured_event WHERE event_id=e.id) AS homeFeatured,
          json_array_length(e.rsvp_questions)>0 AS hasRsvpForm,
          CASE WHEN r.response='ride' THEN 'going' ELSE COALESCE(r.response,'') END AS response
        FROM hub_events e LEFT JOIN hub_event_rsvps r ON r.event_id=e.id AND r.user_id=?
        WHERE e.published=1 AND e.archived_at IS NULL AND (e.starts>=? OR e.ends>?)
      ), ranked AS (
        SELECT *,ROW_NUMBER() OVER (PARTITION BY COALESCE(series_id,id) ORDER BY homeFeatured DESC,starts,id) AS occurrence
        FROM upcoming
      ) SELECT id,title,starts,ends,location,details,homeFeatured,hasRsvpForm,response,rsvpDeadline,graphic_id,graphic_alt,hide_list_title
      FROM ranked WHERE occurrence=1 ORDER BY homeFeatured DESC,starts,id LIMIT 3`).bind(user,now,now).all();
      return json({events:results.map(eventArtwork)});
    }
    if (view==='stats') return eventSeriesStatsRoute(request,db,identity);
    if (view==='filters') {
      const {results}=await db.prepare(`SELECT MIN(category) AS value,'category' AS kind FROM hub_events
        WHERE published=1 AND archived_at IS NULL AND category<>'' GROUP BY category COLLATE NOCASE
        UNION ALL
        SELECT MIN(audience) AS value,'audience' AS kind FROM hub_events
        WHERE published=1 AND archived_at IS NULL AND audience<>'' GROUP BY audience COLLATE NOCASE
        ORDER BY value COLLATE NOCASE`).all();
      return json({categories:results.filter(item=>item.kind==='category').map(item=>item.value),
        audiences:results.filter(item=>item.kind==='audience').map(item=>item.value)});
    }
    if (view==='search') {
      const term=short(query.get('q'),150);
      if (!term) return json({events:[]});
      const now=Date.now();
      const {results}=await db.prepare(`SELECT id,title,details,starts,category,audience FROM hub_events
        WHERE published=1 AND archived_at IS NULL AND (instr(lower(title),lower(?))>0 OR instr(lower(details),lower(?))>0
          OR instr(lower(category),lower(?))>0 OR instr(lower(audience),lower(?))>0)
        ORDER BY COALESCE(ends,starts)<?,
          CASE WHEN COALESCE(ends,starts)>=? THEN starts ELSE -starts END,id LIMIT 20`)
        .bind(term,term,term,term,now,now).all();
      return json({events:results});
    }
    const range=query.has('from')||query.has('until');
    const from=Number(query.get('from')),until=Number(query.get('until'));
    if(range&&(view!=='published'||!query.get('from')||!query.get('until')||
      !Number.isSafeInteger(from)||!Number.isSafeInteger(until)||until<=from||until-from>367*86400000)){
      throw new RequestError('Choose a calendar date range of up to one year.');
    }
    const trash=view==='trash';
    const archived=view==='archived'||trash;
    if (archived) requireManagement(identity,'events');
    const history=manage&&view==='history';
    const upcoming=view==='upcoming';
    const mine=upcoming&&query.get('mine')==='1';
    const includeDrafts=manage&&view!=='published'&&!upcoming;
    const pageable=manage||range||upcoming;
    const requestedPage=Number(query.get('page')??1);
    const page=pageable&&Number.isSafeInteger(requestedPage)&&requestedPage>0&&requestedPage<=100000?requestedPage:1;
    const pageSize=100;
    const now=Date.now(),cutoff=manage?now:now-86400000;
    const where=archived?'1=1':range?'e.published=1 AND (e.starts>=? OR e.ends>?) AND e.starts<?':
      upcoming?'e.published=1 AND (e.starts>=? OR e.ends>?)':
      history?'e.published=1 AND COALESCE(e.ends,e.starts)<?':'(e.published=1 AND COALESCE(e.ends,e.starts)>=?) OR (?=1 AND e.published=0)';
    const dates=archived?[]:range?[from,from,until]:upcoming?[now,now]:history?[cutoff]:[cutoff,Number(includeDrafts)];
    const term=manage?short(query.get('q'),150):'';
    const search=term?` AND (instr(lower(e.title),lower(?))>0 OR instr(lower(e.details),lower(?))>0
      OR instr(lower(e.category),lower(?))>0 OR instr(lower(e.audience),lower(?))>0)`:'';
    const filters=['category','audience'].flatMap(field=>{
      const value=short(query.get(field),60);
      return value?[[field,value]]:[];
    });
    const filterSql=filters.map(([field])=>' AND e.'+field+'=? COLLATE NOCASE').join('');
    const sort=trash?'e.trashed_at DESC':archived?'e.archived_at DESC':history?'e.starts DESC':'e.starts ASC';
    const {results}=await db.prepare(`SELECT e.*, ${eventPaymentColumns}, COALESCE(r.response,'') AS response,
      ${manage?`(SELECT COUNT(*) FROM hub_event_attendance WHERE event_id=e.id AND status='present') AS checkedIn,
        EXISTS (SELECT 1 FROM home_featured_event WHERE event_id=e.id) AS homeFeatured,`:''}
      (SELECT COUNT(*) FROM hub_event_rsvps WHERE event_id=e.id AND response IN ('going','ride')) AS going,
      (SELECT COUNT(*) FROM hub_event_rsvps WHERE event_id=e.id AND response='not_going') AS notGoing
      FROM hub_events e LEFT JOIN hub_event_rsvps r ON r.event_id=e.id AND r.user_id=?
      WHERE e.archived_at IS ${archived?'NOT ':''}NULL AND ${trash?'e.trashed_at>?':'e.trashed_at IS NULL'} AND (${where})${mine?" AND r.response IN ('going','ride')":''}${search}${filterSql}
      ORDER BY ${sort},e.id LIMIT ? OFFSET ?`)
      .bind(user,...(trash?[now-eventTrashRetention]:[]),...dates,...(term?[term,term,term,term]:[]),...filters.map(([,value])=>value),pageSize+Number(pageable),(page-1)*pageSize).all();
    const hasMore=results.length>pageSize;
    if (hasMore) results.pop();
    const events=results.map(row=>({...eventCardData(row,manage),paymentSandbox:stripeSandboxEnabled(env)}));
    return json({events,admin:Boolean(identity.admin),canManage:manage,hasMore});
  }
  if (!id&&method==='POST') {
    requireManagement(identity,'events');
    const d=await payload(request,eventPayloadLimit);
    const now=Date.now();
    const {title,starts,location,details,category,audience}=eventInput(d,now);
    const ends=eventEnd(d.ends,starts,now);
    const deadline=eventRsvpDeadline(d.rsvpDeadline,now);
    const hideListTitle=eventTitlePreference(d.hideListTitle)??0;
    const questions=JSON.stringify(rsvpQuestions(d.rsvpQuestions??[]));
    if (d.published!==undefined&&typeof d.published!=='boolean') throw new RequestError('Choose whether to publish the event.');
    const explicit=d.schedule==='explicit';
    if (d.schedule!==undefined&&!explicit) throw new RequestError('Invalid event schedule.');
    const dates=d.dates===undefined?[starts]:d.dates;
    if (!Array.isArray(dates)||dates.length<1||dates.length>52||dates[0]!==starts||
        dates.some((value,i)=>!Number.isSafeInteger(value)||value>now+315360000000||(i>0&&value<=dates[i-1]))) {
      throw new RequestError('Choose up to 52 unique event dates in order.');
    }
    // Older clients send dates for a weekly schedule without a schedule marker.
    if (!explicit&&dates.some((date,i)=>i>0&&(date-dates[i-1]<6*86400000||date-dates[i-1]>8*86400000))) {
      throw new RequestError('Invalid weekly schedule.');
    }
    const endDates=d.endDates??dates.map(date=>ends===null?null:date+(ends-starts));
    if (!Array.isArray(endDates)||endDates.length!==dates.length||endDates[0]!==ends||
        endDates.some(end=>ends===null?end!==null:end===null||end===undefined)) throw new RequestError('Invalid repeat end dates.');
    const checkedEnds=Array.from(dates,(date,i)=>eventEnd(endDates[i],date,now));
    const deadlines=d.rsvpDeadlines??dates.map(date=>deadline===null?null:deadline+(date-starts));
    if (!Array.isArray(deadlines)||deadlines.length!==dates.length||deadlines[0]!==deadline||
        deadlines.some(value=>(value===null)!==(deadline===null))) throw new RequestError('Invalid repeat RSVP deadlines.');
    const checkedDeadlines=deadlines.map(value=>eventRsvpDeadline(value,now));
    const graphic=await eventGraphic(d.graphic);
    const ids=dates.map(()=>crypto.randomUUID()),series=dates.length>1?crypto.randomUUID():null;
    const statements=dates.map((date,i)=>db.prepare(`INSERT INTO hub_events
      (id,title,starts,location,details,series_id,published,graphic_id,graphic_alt,ends,rsvp_questions,category,audience,rsvp_deadline,hide_list_title) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(ids[i],title,date,location,details,series,Number(d.published!==false),graphic?.id??null,graphic?short(d.graphicAlt,300):'',checkedEnds[i],questions,category??'',audience??'',checkedDeadlines[i],hideListTitle));
    if (graphic) statements.unshift(db.prepare('INSERT INTO event_graphics VALUES (?,?,?)').bind(graphic.id,graphic.mime,graphic.encoded));
    await db.batch(statements);
    return json({id:ids[0],count:ids.length});
  }
  if (!id||!groupId.test(id)) throw new RequestError('Event endpoint not found.',404);
  if(action==='payment-settings')return eventPaymentSettings(request,env,identity,id);
  if(['cancel-registration','request-refund','issue-refund','confirm-manual','decline-manual','review-external-refund'].includes(action))return eventPaymentAction(request,env,identity,id,action);
  if(action==='payment-quote')return paidEventQuoteRoute(request,env,identity,id);
  if(action==='payment-receipt')return paidRegistrationReceipt(request,env,identity,id);
  if(action==='payment-review')return eventPaymentReview(request,env,identity,id);
  if(action==='paid-registration'&&method==='POST'){
    const row=await db.prepare('SELECT rsvp_questions FROM hub_events WHERE id=? AND published=1 AND archived_at IS NULL').bind(id).first();
    if(!row)throw new RequestError('Event not found.',404);
    const data=await payload(request,70000);
    const questions=JSON.parse(row.rsvp_questions);
    if(data.formVersion!==await digest(row.rsvp_questions))throw new RequestError('The RSVP form changed. Open it again.',409);
    const input=data.answers??{};
    if(typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!questions.some(q=>q.id===key)))throw new RequestError('Use the questions in the RSVP form.');
    const answers=questions.map(field=>({id:field.id,label:field.label,answer:rsvpAnswer(field,input[field.id])}));
    if(!Number.isSafeInteger(data.amountCents))throw new RequestError('Review the current registration fee.');
    return startPaidRegistration(request,env,identity,id,row.rsvp_questions,answers,data.amountCents,{method:data.method,code:data.code});
  }
  if (action==='edit'&&method==='GET') {
    requireManagement(identity,'events');
    const event=await db.prepare('SELECT e.*, ' + eventPaymentColumns + ' FROM hub_events e WHERE id=? AND archived_at IS NULL').bind(id).first();
    if(!event)throw new RequestError('This event is no longer available to edit.',404);
    return json({event:{...eventCardData(event,true),paymentSandbox:stripeSandboxEnabled(env)}});
  }
  if (action==='series-stats') return eventSeriesStatsRoute(request,db,identity,id);
  if (action==='attendance') return eventAttendanceRoute(request,db,identity,id);
  if (action==='attendance-import') return eventAttendanceImportRoute(request,db,identity,id);
  if (action==='headcount') return eventHeadcountRoute(request,db,identity,id);
  if (!action&&method==='GET') {
    const event=await db.prepare(`SELECT e.*,${eventPaymentColumns},COALESCE(r.response,'') AS response FROM hub_events e
      LEFT JOIN hub_event_rsvps r ON r.event_id=e.id AND r.user_id=? WHERE e.id=? AND e.published=1 AND e.archived_at IS NULL`).bind(user,id).first();
    if (!event) throw new RequestError('Event not found.',404);
    return json({event:{...eventCardData(event),paymentSandbox:stripeSandboxEnabled(env)}});
  }
  if (action==='rsvp'&&method==='GET') {
    const row=await db.prepare(`SELECT e.rsvp_questions,e.rsvp_deadline,r.answers,${eventPaymentColumns} FROM hub_events e LEFT JOIN hub_event_rsvps r
      ON r.event_id=e.id AND r.user_id=? WHERE e.id=? AND e.published=1 AND e.archived_at IS NULL`).bind(user,id).first();
    if (!row) throw new RequestError('Event not found.',404);
    return json({signedIn:Boolean(identity.email),questions:JSON.parse(row.rsvp_questions),rsvpDeadline:row.rsvp_deadline,
      answers:JSON.parse(row.answers??'[]'),formVersion:await digest(row.rsvp_questions),paymentAmountCents:row.paymentAmountCents,paymentRemaining:row.paymentRemaining,paymentRegularCents:row.paymentRegularCents,paymentEarlyUntil:row.paymentEarlyUntil,paymentAllowCashCheck:Boolean(row.paymentAllowCashCheck),paymentAllowWaiver:Boolean(row.paymentAllowWaiver),paymentRefundPolicy:row.paymentRefundPolicy,paymentSandbox:stripeSandboxEnabled(env),paymentAccepting:acceptsNewPayments(env,'event'),registration:row.paymentAmountCents?await eventRegistrationStatus(db,identity,id):null});
  }
  if (action==='rsvps'&&method==='GET') {
    requireManagement(identity,'events');
    if (!await db.prepare('SELECT 1 FROM hub_events WHERE id=?').bind(id).first()) throw new RequestError('Event not found.',404);
    const after=new URL(request.url).searchParams.get('after')??'';
    if (after&&!groupId.test(after)) throw new RequestError('Invalid RSVP page.');
    const {results}=await db.prepare(`SELECT r.user_id,p.name,a.email,r.response,r.answers,r.updated_at
      FROM hub_event_rsvps r LEFT JOIN profiles p ON p.user_id=r.user_id LEFT JOIN accounts a ON a.user_id=r.user_id
      WHERE r.event_id=? AND r.user_id>? ORDER BY r.user_id LIMIT 51`).bind(id,after).all();
    const hasMore=results.length>50;
    if (hasMore) results.pop();
    return json({respondents:results.map(({user_id,answers,response,...row})=>({...row,response:response==='ride'?'going':response,
      ...(response==='ride'?{requestedRide:true}:{}),answers:JSON.parse(answers)})),
      next:hasMore?results.at(-1).user_id:null});
  }
  if (action==='home-feature'&&['PUT','DELETE'].includes(method)) {
    requireManagement(identity,'events');
    if (method==='DELETE') {
      await db.prepare('DELETE FROM home_featured_event WHERE slot=1 AND event_id=?').bind(id).run();
    } else {
      const now=Date.now();
      const result=await db.prepare(`INSERT INTO home_featured_event(slot,event_id)
        SELECT 1,id FROM hub_events WHERE id=? AND published=1 AND archived_at IS NULL AND (starts>=? OR ends>?)
        ON CONFLICT(slot) DO UPDATE SET event_id=excluded.event_id`).bind(id,now,now).run();
      if (!result.meta.changes) throw new RequestError('Only published upcoming events can be featured.',409);
    }
    return json({ok:true});
  }
  if (action==='publish'&&method==='POST') {
    requireManagement(identity,'events');
    if(!stripeSandboxEnabled(env)&&await db.prepare('SELECT 1 FROM paid_event_settings WHERE event_id=?').bind(id).first())throw new RequestError('Sandbox payments are unavailable.',503);
    const result=await db.prepare('UPDATE hub_events SET published=1 WHERE id=? AND archived_at IS NULL').bind(id).run();
    if (!result.meta.changes) throw new RequestError('This event is unavailable. Restore archived events before publishing.',404);
    return json({ok:true});
  }
  if (action==='duplicate'&&method==='POST') {
    requireManagement(identity,'events');
    const copyId=crypto.randomUUID();
    const result=await db.prepare(`INSERT INTO hub_events
      (id,title,starts,location,details,published,graphic_id,graphic_alt,ends,rsvp_questions,category,audience,rsvp_deadline,hide_list_title)
      SELECT ?,title,starts,location,details,0,graphic_id,graphic_alt,ends,rsvp_questions,category,audience,rsvp_deadline,hide_list_title
      FROM hub_events WHERE id=? AND trashed_at IS NULL`).bind(copyId,id).run();
    if (!result.meta.changes) throw new RequestError('Event not found.',404);
    return json({id:copyId});
  }
  if (action==='trash'&&method==='DELETE') {
    requireManagement(identity,'events');
    const now=Date.now();
    const [result]=await db.batch([
      db.prepare("UPDATE hub_events SET archived_at=COALESCE(archived_at,?),trashed_at=?,published=0 WHERE id=? AND trashed_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=hub_events.id)").bind(now,now,id),
      db.prepare('DELETE FROM home_featured_event WHERE slot=1 AND event_id=? AND changes()>0').bind(id)
    ]);
    if(!result.meta.changes)throw new RequestError('Event unavailable or has payment history. Archive events with payment records instead.',409);
    return json({ok:true});
  }
  if (action==='restore'&&method==='POST') {
    requireManagement(identity,'events');
    const result=await db.prepare('UPDATE hub_events SET archived_at=NULL,trashed_at=NULL,published=0 WHERE id=? AND archived_at IS NOT NULL AND (trashed_at IS NULL OR trashed_at>?)').bind(id,Date.now()-eventTrashRetention).run();
    if (!result.meta.changes) throw new RequestError('This event is no longer archived.',409);
    return json({ok:true});
  }
  if (!action&&method==='PUT') {
    requireManagement(identity,'events');
    const body=await payload(request,eventPayloadLimit);
    const now=Date.now();
    const {title,starts,location,details,category,audience}=eventInput(body,now);
    const current=await db.prepare('SELECT ends,revision FROM hub_events WHERE id=? AND archived_at IS NULL').bind(id).first();
    if (!current) throw new RequestError('Event not found.',404);
    const ends=eventEnd(body.ends===undefined?current.ends:body.ends,starts,now);
    const deadline=eventRsvpDeadline(body.rsvpDeadline,now);
    const hideListTitle=eventTitlePreference(body.hideListTitle);
    const questions=body.rsvpQuestions===undefined?null:JSON.stringify(rsvpQuestions(body.rsvpQuestions));
    const graphic=await eventGraphic(body.graphic);
    const alt=graphic===null?'':body.graphicAlt===undefined?null:short(body.graphicAlt,300);
    if(!Number.isSafeInteger(body.revision)||body.revision<1){
      throw new RequestError('Reload ACS and reopen this event to edit the current version.',409);
    }
    const update=db.prepare(`UPDATE hub_events SET title=?,starts=?,location=?,details=?,category=COALESCE(?,category),audience=COALESCE(?,audience),
      ends=CASE WHEN ? THEN ? ELSE ends END, rsvp_questions=COALESCE(?,rsvp_questions),
      rsvp_deadline=CASE WHEN ? THEN ? ELSE rsvp_deadline END,
      hide_list_title=COALESCE(?,hide_list_title),
      graphic_id=CASE WHEN ? THEN ? ELSE graphic_id END,
      graphic_alt=CASE WHEN NOT ? AND graphic_id IS NULL THEN '' ELSE COALESCE(?,graphic_alt) END
      WHERE id=? AND archived_at IS NULL AND revision=? AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=hub_events.id AND status IN ('pending','paid','review'))`).bind(title,starts,location,details,category,audience,Number(body.ends!==undefined),ends,questions,Number(body.rsvpDeadline!==undefined),deadline,
        hideListTitle,Number(graphic!==undefined),graphic?.id??null,Number(Boolean(graphic)),alt,id,body.revision);
    const result=graphic?(await db.batch([
      db.prepare('INSERT INTO event_graphics SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM hub_events WHERE id=? AND archived_at IS NULL AND revision=?)')
        .bind(graphic.id,graphic.mime,graphic.encoded,id,body.revision),update
    ]))[1]:await update.run();
    if (!result.meta.changes){
      const latest=await db.prepare('SELECT * FROM hub_events WHERE id=? AND archived_at IS NULL').bind(id).first();
      return json({error:'The event changed before your save.',current:latest?eventCardData(latest,true):null},409);
    }
    return json({ok:true});
  }
  if (!action&&method==='POST') return writeRsvp(request,env,identity,id);
  if (!action&&method==='DELETE') {
    requireManagement(identity,'events');
    const [result]=await db.batch([
      db.prepare("UPDATE hub_events SET archived_at=COALESCE(archived_at,?),published=0 WHERE id=? AND trashed_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_orders WHERE purpose='event' AND reference_id=hub_events.id AND status IN ('pending','paid','review'))").bind(Date.now(),id),
      db.prepare('DELETE FROM home_featured_event WHERE slot=1 AND event_id=? AND changes()>0').bind(id)
    ]);
    if (!result.meta.changes){if(!await db.prepare('SELECT 1 FROM hub_events WHERE id=?').bind(id).first())throw new RequestError('Event not found.',404);throw new RequestError('Event could not be archived. Resolve active paid registrations first.',409);}
    return json({ok:true});
  }
  throw new RequestError('Event endpoint not found.',404);
}
