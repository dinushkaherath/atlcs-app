import {notificationCategories,emailOptions} from '../public/notification-categories.js';
import {pushDefaults} from './push-preferences.js';
import {RequestError} from './common.js';
import {json,payload} from './http.js';

export function deliveryCategory(category,scope={}){
  return scope.deliveryCategory??(category==='messages'?(scope.directId?'direct':'group'):category);
}

export function inboxChoice(category,user){
  return `COALESCE((SELECT inbox FROM notification_delivery WHERE user_id=${user} AND category='${category}'),${notificationCategories[category]?.[1]?1:0})=1`;
}

export function pushChoice(category,legacy,overrides={}){
  const fallback=notificationCategories[category]?.[2];
  return Boolean(overrides[category]??(fallback===true?true:fallback?legacy[fallback]??pushDefaults[fallback]:false));
}

export async function deliverySettings(request,db,identity){
  if(!identity.email)throw new RequestError('Sign in to manage notifications.',401);
  const user=identity.userId;
  if(request.method==='GET'){
    const [legacy,{results}]=await Promise.all([
      db.prepare('SELECT messages,announcements,media,reels,events FROM push_preferences WHERE user_id=?').bind(user).first(),
      db.prepare('SELECT category,inbox,push FROM notification_delivery WHERE user_id=?').bind(user).all()
    ]);
    const mail=await db.prepare('SELECT category,enabled FROM email_preferences WHERE user_id=?').bind(user).all();
    const settings=Object.fromEntries(mail.results.map(row=>[row.category,Boolean(row.enabled)]));
    const emails=Object.entries(emailOptions).map(([key,[,fallback]])=>['email_'+key,{email:settings[key]??fallback}]);
    const byCategory=Object.fromEntries(results.map(row=>[row.category,row]));
    return json(Object.fromEntries(Object.entries(notificationCategories).map(([category,[,inbox]])=>[
      category,{inbox:Boolean(byCategory[category]?.inbox??inbox),push:pushChoice(category,legacy??{},{[category]:byCategory[category]?.push})}
    ]).concat(emails)));
  }
  if(request.method!=='PUT')throw new RequestError('Use PUT to save notification settings.',405);
  const body=await payload(request,4096);
  const all=Object.entries(body??{});
  const choices=all.filter(([name])=>!name.startsWith('email_'));
  const emails=all.filter(([name])=>name.startsWith('email_'));
  if(emails.some(([name,v])=>!Object.hasOwn(emailOptions,name.slice(6))||typeof v?.email!=='boolean'||Object.keys(v).length!==1))throw new RequestError('Invalid email preference.');
  if(!all.length||choices.some(([name,choice])=>!Object.hasOwn(notificationCategories,name)||
      !choice||!Object.keys(choice).length||Object.entries(choice).some(([key,value])=>!['inbox','push'].includes(key)||typeof value!=='boolean'))){
    throw new RequestError('Select valid notification categories and methods.');
  }
  await db.batch(choices.map(([category,{inbox,push}])=>db.prepare(`INSERT INTO notification_delivery VALUES(?,?,?,?)
    ON CONFLICT(user_id,category) DO UPDATE SET inbox=COALESCE(excluded.inbox,notification_delivery.inbox),
    push=COALESCE(excluded.push,notification_delivery.push)`)
    .bind(user,category,inbox===undefined?null:Number(inbox),push===undefined?null:Number(push))).concat(emails.flatMap(([name,{email}])=>{
      const key=name.slice(6);
      const writes=[db.prepare('INSERT INTO email_preferences VALUES(?,?,?) ON CONFLICT(user_id,category) DO UPDATE SET enabled=excluded.enabled').bind(user,key,Number(email))];
      if(key==='reading'&&email)writes.push(db.prepare("INSERT OR IGNORE INTO notification_delivery VALUES(?,'reading',0,0)").bind(user));
      return writes;
    })));
  return json({ok:true});
}
