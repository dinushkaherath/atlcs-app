import books from '../public/assets/rcv/books.json' with {type:'json'};
import {chapterWordCounts} from '../public/assets/rcv/word-counts.js';
import {expandGetRootedReading,parseGetRootedReading} from '../public/bible-references.js';
import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {defaultQuietHours,morningRevivalKey} from '../public/quiet-hours.js';
import {getRootedStart,getRootedWeeks} from '../public/get-rooted-schedule.js';
import {quietHoursColumns} from './quiet-hours.js';
import {sendTargetedNotice} from './notifications.js';

export async function planReminders(request,db,identity){
  if(!identity.email)throw new RequestError('Sign in to manage reading reminders.',401);
  const user=identity.userId;
  if(request.method==='GET'){
    const {results}=await db.prepare('SELECT plan,time,zone FROM reading_plan_reminders WHERE user_id=?').bind(user).all();
    if(!results.length){
      const legacy=await db.prepare(`SELECT COALESCE(json_extract(p.value,'$'),'get-rooted') AS plan,
        '09:00' AS time,COALESCE(q.zone,?) AS zone FROM notification_delivery d
        LEFT JOIN account_content p ON p.user_id=d.user_id AND p.kind='reading-selection' AND p.item='active'
        LEFT JOIN quiet_hours q ON q.user_id=d.user_id
        WHERE d.user_id=? AND d.category='reading' AND (d.inbox=1 OR d.push=1 OR (d.category='reading' AND EXISTS(SELECT 1 FROM email_preferences ep WHERE ep.user_id=d.user_id AND ep.category='reading' AND ep.enabled=1)))`).bind(defaultQuietHours.zone,user).first();
      if(legacy)results.push(legacy);
    }
    const speed=await db.prepare('SELECT words_per_minute FROM reading_reminder_speed WHERE user_id=?').bind(user).first();
    return json({plans:results,wordsPerMinute:speed?.words_per_minute??200});
  }
  if(request.method!=='PUT')throw new RequestError('Use PUT to save reminders.',405);
  const {plan,time,zone,wordsPerMinute}=await payload(request,1024);
  if(typeof plan!=='string'||!/^(get-rooted|preset:.{1,80}|custom:[a-f0-9-]{36})$/.test(plan)||
    (time!==null&&(typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)))||
    typeof zone!=='string'||!zone)throw new RequestError('Choose a plan and a valid reminder time.');
  if(wordsPerMinute!==undefined&&(!Number.isInteger(wordsPerMinute)||wordsPerMinute<1||wordsPerMinute>10000))throw new RequestError('Enter a reading speed from 1 to 10,000 words per minute.');
  try{localParts(Date.now(),zone);}catch{throw new RequestError('Choose a valid time zone.');}
  const writes=[db.prepare(`INSERT OR IGNORE INTO reading_plan_reminders
    SELECT d.user_id,COALESCE(json_extract(p.value,'$'),'get-rooted'),'09:00',COALESCE(q.zone,?)
    FROM notification_delivery d LEFT JOIN account_content p ON p.user_id=d.user_id AND p.kind='reading-selection' AND p.item='active'
    LEFT JOIN quiet_hours q ON q.user_id=d.user_id WHERE d.user_id=? AND d.category='reading' AND (d.inbox=1 OR d.push=1 OR (d.category='reading' AND EXISTS(SELECT 1 FROM email_preferences ep WHERE ep.user_id=d.user_id AND ep.category='reading' AND ep.enabled=1)))
    AND NOT EXISTS(SELECT 1 FROM reading_plan_reminders WHERE user_id=d.user_id)`).bind(defaultQuietHours.zone,user),
    db.prepare(`INSERT INTO reading_plan_reminders VALUES(?,?,?,?) ON CONFLICT(user_id,plan)
      DO UPDATE SET time=excluded.time,zone=excluded.zone`).bind(user,plan,time,zone)];
  if(wordsPerMinute!==undefined)writes.push(db.prepare(`INSERT INTO reading_reminder_speed(user_id,words_per_minute) VALUES(?,?)
    ON CONFLICT(user_id) DO UPDATE SET words_per_minute=excluded.words_per_minute`).bind(user,wordsPerMinute));
  if(time)writes.push(db.prepare(`INSERT INTO notification_delivery VALUES(?,'reading',1,1)
    ON CONFLICT(user_id,category) DO UPDATE SET inbox=1 WHERE COALESCE(inbox,0)=0 AND COALESCE(push,0)=0 AND NOT EXISTS(SELECT 1 FROM email_preferences ep WHERE ep.user_id=excluded.user_id AND ep.category='reading' AND ep.enabled=1)`).bind(user));
  await db.batch(writes);
  return json({ok:true});
}

function localParts(now,zone){
  return Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
    timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  }).formatToParts(now).filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
}

async function readingFor(db,user,date,plan){
  if(plan.startsWith('custom:')){
    const row=await db.prepare(`SELECT value FROM account_content WHERE user_id=? AND kind='reading-plan' AND item=?`).bind(user,plan).first();
    return JSON.parse(row?.value??'null')?.entries.find(([day])=>day===date)?.[1];
  }
  if(plan.startsWith('preset:')){
    const row=await db.prepare('SELECT entries FROM reading_plans WHERE id=?').bind(plan.slice(7)).first();
    return JSON.parse(row?.entries??'[]').find(([day])=>day===date)?.[1];
  }
  const row=await db.prepare('SELECT reading FROM reading_schedule WHERE date=?').bind(date).first();
  const offset=(Date.parse(date+'T00:00:00Z')-getRootedStart)/86400000;
  return row?.reading??getRootedWeeks[Math.floor(offset/7)]?.[offset%7];
}

async function readingCompleted(db,user,plan,date,reading){
  const chapters=expandGetRootedReading(reading,books);
  if(!chapters.length)return false;
  const row=await db.prepare("SELECT value FROM account_content WHERE user_id=? AND kind='reading-progress' AND item=?")
    .bind(user,plan+'|'+date).first();
  const marks=JSON.parse(row?.value??'{}');
  // Match the reader: all scheduled chapters must be marked, not merely a
  // previous completion timestamp or a mark for another day or plan.
  return chapters.every(({book,chapter})=>Boolean(marks[book+':'+chapter]));
}

export async function readingEmailDue(db,row,now){
  if(now-row.created>3600000)return false;
  const parts=row.path.split('/'),plan=decodeURIComponent(parts[2]),date=parts[3];
  const reading=await readingFor(db,row.user_id,date,plan);
  return reading&&!await readingCompleted(db,row.user_id,plan,date,reading);
}

function readingReminderBody(reading,wordsPerMinute=200){
  const passages=parseGetRootedReading(reading,books,{strict:true});
  if(!passages.length)return reading;
  let words=0;
  for(const {book,startChapter,endChapter} of passages){
    for(let chapter=startChapter;chapter<=endChapter;chapter++)words+=chapterWordCounts[book][chapter-1];
  }
  const minutes=Math.max(1,Math.round(words/wordsPerMinute));
  return reading+' · About '+minutes+(minutes===1?' minute':' minutes')+' to read.';
}

export async function runPersonalReminders(env,now=Date.now(),category=null){
  const db=env.DB;
  const {results}=await db.prepare(`SELECT d.user_id,d.category,${quietHoursColumns},p.value AS plan,m.plan AS reminder_plan,m.time AS reminder_time,m.zone AS reminder_zone,s.words_per_minute
    FROM notification_delivery d LEFT JOIN quiet_hours q ON q.user_id=d.user_id
    LEFT JOIN morning_revival r ON r.user_id=d.user_id
    LEFT JOIN account_content p ON p.user_id=d.user_id AND p.kind='reading-selection' AND p.item='active'
    LEFT JOIN reading_plan_reminders m ON d.category='reading' AND m.user_id=d.user_id
    LEFT JOIN reading_reminder_speed s ON d.category='reading' AND s.user_id=d.user_id
    WHERE d.category IN ('reading','revival') AND (d.inbox=1 OR d.push=1 OR (d.category='reading' AND EXISTS(SELECT 1 FROM email_preferences ep WHERE ep.user_id=d.user_id AND ep.category='reading' AND ep.enabled=1)))
    AND (? IS NULL OR d.category=?)`).bind(category,category).all();
  let count=0;
  for(const row of results){
    const schedule={...defaultQuietHours,...Object.fromEntries(Object.entries(row).filter(([,value])=>value!==null))};
    let key,message;
    if(row.category==='revival'){
      const next=morningRevivalKey(schedule,now+300000),current=morningRevivalKey(schedule,now);
      key=morningsStarting(current,next,morningRevivalKey(schedule,now-300000));
      message={title:'Morning Revival',body:'Set aside time for today’s Scripture.',path:'#home',tag:'morning-revival'};
    }else{
      if(row.reminder_plan&&!row.reminder_time)continue;
      const time=row.reminder_time??'09:00',zone=row.reminder_zone??schedule.zone;
      let date;
      // Look five elapsed minutes ahead, retaining the reading day across midnight and DST.
      const readingTime=now+5*60000;
      for(let offset=0;offset<(row.reminder_plan?5:15);offset++){
        const {year,month,day,hour,minute}=localParts(readingTime-offset*60000,zone);
        if(hour+':'+minute===time){date=year+'-'+month+'-'+day;break;}
      }
      if(!date)continue;
      const plan=row.reminder_plan??JSON.parse(row.plan??'null')??'get-rooted';
      const reading=await readingFor(db,row.user_id,date,plan);
      if(!reading)continue;
      if(await readingCompleted(db,row.user_id,plan,date,reading))continue;
      key=row.reminder_plan?date+':'+time+':'+plan:date;
      message={title:'Today’s Bible reading',body:readingReminderBody(reading,row.words_per_minute??200),path:'#bible/plan/'+encodeURIComponent(plan)+'/'+date,tag:'reading-schedule-'+plan+'-'+date+'-'+time};
    }
    if(key&&await sendTargetedNotice(env,row.category,{user:row.user_id},message,
      row.category+':'+encodeURIComponent(key).replace(/%/g,'-')+':'+row.user_id,now))count++;
  }
  return count;
}

function morningsStarting(current,next,previous){
  return current&&!previous?current:!current?next:null;
}
