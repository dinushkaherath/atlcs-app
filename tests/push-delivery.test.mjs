import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker,{deliverPushRequest} from '../worker/index.js';
const endpoint='https://fcm.googleapis.com/fcm/send/example';
const recipient={endpoint,user_id:'a',created:1,p256dh:'key',auth_secret:'secret'};
test('push delivery handles HTTP failures, expiry and renewed subscriptions',async()=>{
 const db=new DatabaseSync(':memory:');
 try {
 db.exec('CREATE TABLE push_subscriptions(endpoint TEXT PRIMARY KEY,user_id TEXT,created INTEGER,p256dh TEXT,auth_secret TEXT)');
 db.prepare('INSERT INTO push_subscriptions VALUES (?,?,?,?,?)').run(endpoint,'a',1,'key','secret');
 const env={DB:{prepare:sql=>({bind:(...args)=>({run:async()=>db.prepare(sql).run(...args)})})}};
 const deliver=status=>deliverPushRequest(env,recipient,{},undefined,async(url,opts)=>{assert.equal(url,endpoint);assert.equal(opts.redirect,'manual');assert.ok(opts.signal);return new Response(null,{status});});
 assert.equal(await deliver(201),'accepted');
 for(const status of [302,401,429,503])await assert.rejects(deliver(status),new RegExp('HTTP '+status));
 assert.equal(db.prepare('SELECT count(*) n FROM push_subscriptions').get().n,1);
 db.exec('UPDATE push_subscriptions SET created=2');
 assert.equal(await deliver(410),'expired');
 assert.equal(db.prepare('SELECT count(*) n FROM push_subscriptions').get().n,1);
 db.exec('UPDATE push_subscriptions SET created=1');
 assert.equal(await deliver(404),'expired');
 assert.equal(db.prepare('SELECT count(*) n FROM push_subscriptions').get().n,0);
 }finally{db.close();}
});
test('push timeout aborts a stalled request',async()=>{
 await assert.rejects(deliverPushRequest({},recipient,{},undefined,async(url,{signal})=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(new Response(null,{status:201})),1000);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});}),10),{name:'TimeoutError'});
});
test('scheduled maintenance continues independent tasks after reminder failure',async()=>{
 const calls=[];
 const env={DB:{prepare(sql){calls.push(sql);return {bind(){return this;},async all(){throw new Error('simulated outage');},async run(){return {};}};}}};
 await assert.rejects(worker.scheduled({scheduledTime:Date.now()},env),/scheduled maintenance tasks failed/);
 assert.ok(calls.some(sql=>sql.startsWith('DELETE FROM auth_attempts')));
});
