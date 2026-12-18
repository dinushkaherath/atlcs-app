import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const app=await readFile('public/app.js','utf8');
const sw=await readFile('public/sw.js','utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const unreadCode=app.slice(app.indexOf('const messageLink='),app.indexOf('showAvatar(document.querySelector'))+'\nrefreshMessageBadge(true);';
test('visible unread badge polls without reopening, refreshes on read, push and resume, and pauses when hidden',async()=>{
  const win={},doc={},worker={},badge={};let time=100000,total=2,calls=0,tick,interval;
  const document={hidden:false,querySelector:()=>({append(){},setAttribute(){}}),createElement:()=>{if(!badge.created){badge.created=true;return badge;}return {};},addEventListener:(name,fn)=>doc[name]=fn};
  const navigator={onLine:true,serviceWorker:{addEventListener:(name,fn)=>worker[name]=fn}};
  vm.runInNewContext(unreadCode, {document,navigator,window:{addEventListener:(name,fn)=>win[name]=fn},Date:{now:()=>time},api:async()=>{calls++;return {total};},setInterval:(fn,ms)=>{tick=fn;interval=ms;}});
  await flush();assert.equal(badge.textContent,'2');assert.equal(interval,10000);
  total=3;time+=interval;tick();await flush();assert.equal(badge.textContent,'3');
  total=0;win['acs-messages-read']();await flush();assert.equal(badge.hidden,true);
  total=4;worker.message({data:{type:'acs-messages-changed'}});await flush();assert.equal(badge.textContent,'4');
  const before=calls;document.hidden=true;time+=interval;tick();await flush();assert.equal(calls,before);
  document.hidden=false;total=5;doc.visibilitychange();await flush();assert.equal(badge.textContent,'5');
  navigator.onLine=false;time+=interval;tick();await flush();assert.equal(badge.textContent,'5');
  navigator.onLine=true;total=6;win.online();await flush();assert.equal(badge.textContent,'6');
});
test('steady unread counts back off, and visible windows handle push without a duplicate badge request',async()=>{
  const win={};let time=100000,calls=0,tick;
  const document={hidden:false,querySelector:()=>({append(){},setAttribute(){}}),createElement:()=>({}),addEventListener(){}};
  const navigator={onLine:true};
  vm.runInNewContext(unreadCode, {document,navigator,window:{addEventListener:(name,fn)=>win[name]=fn},Date:{now:()=>time},api:async()=>{calls++;return {total:1,notifications:2,deviceTotal:2};},setInterval:fn=>{tick=fn;}});
  await flush();time+=10000;tick();await flush();assert.equal(calls,2);
  time+=10000;tick();await flush();assert.equal(calls,2);
  win['acs-messages-read']();await flush();assert.equal(calls,3);

  const handlers={},signals=[];let fetched=false;
  const self={location:{href:'https://example.test/sw.js'},navigator:{setAppBadge(){}},addEventListener:(name,fn)=>handlers[name]=fn,registration:{showNotification:async()=>{}},clients:{matchAll:async()=>[{visibilityState:'visible',postMessage:value=>signals.push(value.type)}]}};
  vm.runInNewContext(sw,{self,URL,fetch:()=>{fetched=true;}});
  let task;
  handlers.push({data:{json:()=>({path:'#events'})},waitUntil:value=>task=value});await task;
  assert.deepEqual(signals,['acs-notifications-changed']);assert.equal(fetched,false);
});
test('foreground events share the current unread request while a read queues a fresh count',async()=>{
  const win={},doc={},requests=[];
  const document={hidden:false,querySelector:()=>({append(){},setAttribute(){}}),createElement:()=>({}),addEventListener:(name,fn)=>doc[name]=fn};
  const navigator={onLine:true};
  vm.runInNewContext(unreadCode, {document,navigator,window:{addEventListener:(name,fn)=>win[name]=fn},Date,api:()=>new Promise(resolve=>requests.push(resolve)),setInterval(){}});
  win.focus();doc.visibilitychange();
  requests[0]({total:2});await flush();
  assert.equal(requests.length,1);
  win.focus();win['acs-messages-read']();
  requests[1]({total:2});await flush();
  assert.equal(requests.length,3);
  requests[2]({total:0});await flush();
});
test('message push signals open app windows while preserving native notification',async()=>{
  const handlers={},signals=[],notifications=[];
  const self={location:{href:'https://example.test/sw.js?v=test'},addEventListener:(name,fn)=>handlers[name]=fn,registration:{showNotification:async(...args)=>notifications.push(args)},clients:{matchAll:async()=>[{postMessage:value=>signals.push(value.type)}]}};
  vm.runInNewContext(sw,{self,URL});let task;
  handlers.push({data:{json:()=>({path:'#messages',title:'New message'})},waitUntil:p=>task=p});await task;
  assert.deepEqual(signals,['acs-messages-changed']);assert.equal(notifications.length,1);
});
test('installed app badge mirrors unread count and clears on read or access loss',async()=>{
  const win={},values=[];let total=4,denied=false;
  const document={hidden:false,querySelector:()=>({append(){},setAttribute(){}}),createElement:()=>({}),addEventListener(){}};
  const navigator={onLine:true,setAppBadge:async n=>values.push(n),clearAppBadge:async()=>values.push(0)};
  vm.runInNewContext(unreadCode, {document,navigator,window:{addEventListener:(n,f)=>win[n]=f},Date,api:async()=>{if(denied)throw Object.assign(Error('denied'),{status:403});return {total};},setInterval(){}});
  await flush();total=0;win['acs-messages-read']();await flush();total=2;win['acs-messages-read']();await flush();denied=true;win['acs-messages-read']();await flush();assert.deepEqual(values,[4,0,2,0]);
});
test('background message push updates native badge from authenticated unread API without an open window',async()=>{
  const handlers={},values=[],notifications=[];let status=200,total=7;
  const self={location:{href:'https://example.test/sw.js?v=test'},navigator:{setAppBadge:async n=>values.push(n),clearAppBadge:async()=>values.push(0)},addEventListener:(name,fn)=>handlers[name]=fn,registration:{showNotification:async(...args)=>notifications.push(args)},clients:{matchAll:async()=>[]}};
  vm.runInNewContext(sw,{self,URL,fetch:async(url,init)=>{assert.equal(url.pathname,'/api/notification-unread');assert.equal(init.credentials,'same-origin');if(status===500)throw Error('offline');return new Response(JSON.stringify({total}),{status});}});
  async function push(){let task;handlers.push({data:{json:()=>({path:'#messages'})},waitUntil:p=>task=p});await task;}
  await push();await push();status=500;await push();status=403;await push();assert.deepEqual(values,[7,7,0]);assert.equal(notifications.length,4);
});
test('announcement badge refreshes immediately on push and read and contributes to device badge',async()=>{
  const badges=[],win={},worker={},values=[];let counts={total:2,announcements:3};
  const document={hidden:false,querySelector:()=>({append(){},setAttribute(){}}),createElement:()=>{const b={};badges.push(b);return b;},addEventListener(){}};
  const navigator={onLine:true,setAppBadge:async n=>values.push(n),serviceWorker:{addEventListener:(n,f)=>worker[n]=f}};
  vm.runInNewContext(unreadCode, {document,navigator,window:{addEventListener:(n,f)=>win[n]=f},Date,api:async()=>counts,setInterval(){}});
  await flush();assert.equal(badges[0].textContent,'2');assert.equal(badges[1].textContent,'3');assert.deepEqual(values,[5]);
  counts={total:2,announcements:4};worker.message({data:{type:'acs-announcements-changed'}});await flush();assert.equal(badges[1].textContent,'4');
  counts={total:2,announcements:0};win['acs-announcements-read']();await flush();assert.equal(badges[1].hidden,true);assert.deepEqual(values,[5,6,2]);
});
test('announcement push displays text, updates native badge and signals the open app',async()=>{
  const handlers={},values=[],signals=[],notifications=[];
  const self={location:{href:'https://example.test/sw.js'},navigator:{setAppBadge:async n=>values.push(n)},addEventListener:(name,fn)=>handlers[name]=fn,registration:{showNotification:async(...args)=>notifications.push(args)},clients:{matchAll:async()=>[{postMessage:m=>signals.push(m.type)}]}};
  vm.runInNewContext(sw,{self,URL,fetch:async()=>Response.json({total:2,announcements:3})});
  let task;handlers.push({data:{json:()=>({path:'#announcements/12345678-1234-1234-1234-123456789abc',title:'Meeting',body:'Tonight at 7'})},waitUntil:p=>task=p});await task;
  assert.equal(notifications[0][0],'Meeting');assert.equal(notifications[0][1].body,'Tonight at 7');assert.deepEqual(values,[5]);assert.deepEqual(signals,['acs-announcements-changed']);
  assert.equal(notifications[0][1].icon,'assets/acs-icon.png');
  assert.equal(notifications[0][1].actions[0].title,'View announcement');
});

test('opening a push marks its exact inbox notification read and opens its destination',async()=>{
  const handlers={},updates=[],opened=[];
  const origin='https://example.test',inboxId='push:12345678-1234-1234-1234-123456789abc:user-id';
  const path='#announcements/12345678-1234-1234-1234-123456789abc';
  const client={
    url:origin+'/#home',
    focus:async()=>{},
    postMessage:(message,ports)=>{
      if(ports){opened.push(message.path);ports[0].postMessage(true);}
      else updates.push(message.type);
    }
  };
  const self={
    location:{href:origin+'/sw.js'},
    registration:{scope:origin+'/'},
    addEventListener:(name,fn)=>handlers[name]=fn,
    clients:{matchAll:async()=>[client]}
  };
  const requests=[];
  vm.runInNewContext(sw,{self,URL,MessageChannel,setTimeout,clearTimeout,fetch:async(url,opts)=>{
    requests.push({url:url.href,body:JSON.parse(opts.body)});
    return Response.json({ok:true});
  }});
  let task;
  handlers.notificationclick({notification:{data:{path,inboxId},close(){}},waitUntil:promise=>task=promise});
  await task;
  assert.deepEqual(requests,[{url:origin+'/api/inbox/status',body:{ids:[inboxId],read:true}}]);
  assert.deepEqual(opened,[path]);
  assert.deepEqual(updates,['acs-notifications-changed']);
});

test('reading reminder pushes keep the selected plan as their destination',async()=>{
  const handlers={},notifications=[];
  const self={navigator:{},location:{href:'https://example.test/sw.js'},addEventListener:(name,fn)=>handlers[name]=fn,
    registration:{showNotification:async(title,options)=>notifications.push(options)},clients:{matchAll:async()=>[]}};
  vm.runInNewContext(sw,{self,URL});
  for(const plan of ['get-rooted','preset:john & acts','custom:12345678-1234-1234-1234-123456789abc']){
    for(const suffix of ['', '/2026-12-08']){
      const path='#bible/plan/'+encodeURIComponent(plan)+suffix;
      let task;
      handlers.push({data:{json:()=>({path})},waitUntil:promise=>task=promise});
      await task;
      assert.equal(notifications.at(-1).data.path,path);
    }
    let task;
    handlers.push({data:{json:()=>({path:'#bible/plan/'+encodeURIComponent(plan),tag:'reading-schedule-'+plan+'-2026-12-07-09:00'})},waitUntil:promise=>task=promise});
    await task;
    assert.equal(notifications.at(-1).data.path,'#bible/plan/'+encodeURIComponent(plan)+'/2026-12-07');
  }
});

test('a badge response started before a read cannot restore older unread counts',async()=>{
  const handlers={},requests=[],badges=[];
  const document={hidden:false,querySelector:()=>({append(){},setAttribute(){}}),
    createElement:()=>{const badge={};badges.push(badge);return badge;},addEventListener(){}};
  const window={addEventListener:(name,handler)=>handlers[name]=handler};
  vm.runInNewContext(unreadCode,{document,window,navigator:{onLine:true},Date,
    api:()=>new Promise(resolve=>requests.push(resolve)),setInterval(){}});
  requests[0]({total:1,notifications:1});await flush();
  assert.equal(badges[1].textContent,'1');
  handlers.focus();
  handlers['acs-announcements-read']();
  requests[1]({total:1,notifications:8});await flush();
  assert.equal(badges[1].textContent,'1');
  requests[2]({total:0,notifications:0});await flush();
  assert.equal(badges[1].hidden,true);
});

test('a dated reading survives a cold notification launch with a dropped fragment',async()=>{
  const handlers={},origin='https://example.test',path='#bible/plan/preset%3Ajohn%20%26%20acts/2026-12-14';
  let launch,task;
  const self={location:{href:origin+'/sw.js'},registration:{scope:origin+'/'},
    addEventListener:(name,fn)=>handlers[name]=fn,
    clients:{matchAll:async()=>[],openWindow:async url=>{launch=new URL(url);}}};
  vm.runInNewContext(sw,{self,URL});
  handlers.notificationclick({notification:{data:{path},close(){}},waitUntil:p=>task=p});
  await task;
  assert.equal(launch.hash,path);
  launch.hash='#home';
  const startup=await readFile(new URL('../public/startup.js',import.meta.url),'utf8');
  vm.runInNewContext(startup.slice(startup.indexOf('  const entry='),startup.indexOf('  const recoveryParam=')),
    {URL,location:launch,history:{replaceState:(_state,_title,url)=>{launch=url;}}});
  assert.equal(launch.href,origin+'/'+path);
});
