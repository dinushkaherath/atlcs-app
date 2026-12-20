const scriptParams=new URL(self.location.href).searchParams;
const version=scriptParams.get('v');
const repair=scriptParams.get('repair');
const STATIC_CACHE='atlcs-static-'+(version||'2.1')+(repair&&/^[a-z0-9]{1,20}$/.test(repair)?'-repair-'+repair:'');
const SHELL=['/','/styles/fonts.css','/assets/fonts/dmsans-latin.woff2','/assets/fonts/dmsans-latin-ext.woff2','/assets/fonts/manrope-latin.woff2','/assets/fonts/manrope-latin-ext.woff2','/style.css','/styles/layout.css','/styles/glimmers.css','/styles/theme.css','/styles/refinements.css','/app.js','/item-links.js','/domain-endings.js','/startup.js','/viewport.js','/styles-later.js','/api.js','/features/bible.js','/features/reading-plans.js','/features/reading-storage.js','/assets/rcv/word-counts.js','/bible-references.js','/scripture-schedule.js','/pronunciations.js','/assets/bible-pronunciations.json','/get-rooted-schedule.js','/bible-translations.js','/bible-book-revisions.js','/features/offline-library.js','/songbase-data.js','/song-media.js','/assets/song-index.json','/assets/english-hymnal-index.json','/assets/translated-hymnal-index.json','/features/songs.js','/features/custom-songs.js','/features/data.js','/features/search.js','/features/search-phrase.js','/story-playback.js','/ui.js','/preference-sync.js','/account-content.js','/groups.js','/player.js','/media-analytics.js','/app-usage.js','/usage-pages.js','/features/app-usage-admin.js','/youtube.js','/features/youtube-floating.js','/offline-media.js','/reels.js','/admin.js','/features/admin-workspace.js','/features/media-analytics-admin.js','/features/asset-library.js','/features/shared-albums.js','/features/album-viewer.js','/features/zoom-stage.js','/wheel-swipe.js','/features/save-to-photos.js','/song-lyrics.js','/song-chords.js','/chord-charts.js','/features/account.js','/features/account-entry.js','/features/signup.js','/features/staff-signups.js','/features/announcements.js','/announcement-links.js','/team-routes.js','/features/catalog.js','/features/community-common.js','/features/components.js','/features/dashboard.js','/features/scripture-schedule.js','/features/events.js','/event-calendar.js','/features/event-repeat.js','/features/events-rsvp.js','/features/events-attendance.js','/features/event-series-stats.js','/features/event-manage.js','/features/event-headcount.js','/headcount-calc.js','/event-rsvp-fields.js','/csv.js','/features/fellowship.js','/features/forms.js','/features/glimmers.js','/features/glimmer-tags.js','/features/glimmer-camera.js','/features/home.js','/features/resource-pages.js','/features/personal-library.js','/features/payment-sandbox.js','/features/giving.js','/features/shop.js','/features/finance.js','/features/finance-budget.js','/finance-budget-calc.js','/features/image-upload.js','/features/media.js','/features/media-order.js','/features/manage-collections.js','/features/manage-more.js','/features/manage-users.js','/features/messages.js','/features/admin-messages.js','/features/chat-search.js','/features/chat-attachments.js','/features/direct-messages.js','/chat-mentions.js','/features/navigation.js','/features/notifications.js','/quiet-hours.js','/notification-categories.js','/features/morning-revival.js','/features/seven-minutes.js','/features/photo-frame.js','/features/photo-viewer.js','/features/profile.js','/features/routes.js','/features/staff.js','/features/staff-grid.js','/features/timesheet-zone.js','/features/staff-reports.js','/features/staff-settings.js','/features/staff-students.js','/features/student-filters.js','/features/student-export.js','/vendor/pdfmake.js','/features/appointments.js','/features/staff-dashboard.js','/features/staff-coord.js','/features/staff-library.js','/features/team-history.js','/features/library-viewer.js','/features/library-files.js','/features/library-clash.js','/features/library-history.js','/features/library-share.js','/features/library-comments.js','/features/library-import.js','/features/library-upload.js','/features/library-pdf-text.js','/features/library-organize.js','/office-import.js','/document-tabs.js','/unzip.js','/features/shared-files.js','/features/library-editors.js','/features/editor-builds.js','/features/library-studio.js','/features/library-schedule.js','/schedule-calc.js','/features/library-presence.js','/features/library-export.js','/features/library-chart.js','/features/library-print-tab.js','/vendor/office/doc.js','/vendor/office/deck.js','/vendor/office/book.js','/library-sheet.js','/vendor/fflate.js','/features/coord-documents.js','/vendor/ot-text.js','/coord-calc.js','/features/staff-todos.js','/features/staff-ui.js','/staff-calc.js','/styles/staff.css','/features/theme.js','/features/transpose.js','/features/updates.js','/features/uploads.js','/features/verse-tools.js','/manifest.webmanifest','/assets/acs-icon.png','/assets/acs-intro.jpg','/assets/acs-intro-preview.jpg','/ebooks.js','/features/studies.js','/features/ebooks.js','/features/pdf-reader.js','/assets/pdfjs/5.7.284/pdf.min.mjs','/assets/pdfjs/5.7.284/pdf.worker.min.mjs','/assets/pdfjs/5.7.284/standard_fonts/FoxitSerif.pfb','/assets/pdfjs/5.7.284/standard_fonts/FoxitSerifBold.pfb','/assets/pdfjs/5.7.284/standard_fonts/LiberationSans-Regular.ttf','/assets/pdfjs/5.7.284/standard_fonts/LiberationSans-Bold.ttf','/assets/ebooks/himself.pdf'];
const shellPaths=new Set(SHELL);
const accountAsset=path=>/^\/assets\/(?:bible\/|rcv\/.*\.json$|ebooks\/|(?:bible-pronunciations|[a-z-]*song-index|[a-z-]*hymnal-index)\.json$)/.test(path);
// Team files (2.7 MB) are only installed for staff: a staff account's app asks for them, and any device keeps
// one once it has been opened. They stay in SHELL so release checks still cover their imports.
const STAFF_SHELL=new Set(['/features/staff.js','/features/staff-grid.js','/features/timesheet-zone.js','/features/staff-reports.js','/features/staff-settings.js','/features/staff-students.js','/features/student-filters.js','/features/student-export.js','/vendor/pdfmake.js','/features/appointments.js','/features/staff-dashboard.js','/features/staff-coord.js','/features/staff-library.js','/features/team-history.js','/features/library-viewer.js','/features/library-files.js','/features/library-clash.js','/features/library-history.js','/features/library-share.js','/features/library-comments.js','/features/library-import.js','/features/library-upload.js','/features/library-pdf-text.js','/features/library-organize.js','/office-import.js','/document-tabs.js','/unzip.js','/features/library-editors.js','/features/editor-builds.js','/features/library-studio.js','/features/library-schedule.js','/schedule-calc.js','/features/library-presence.js','/features/library-export.js','/features/library-chart.js','/features/library-print-tab.js','/vendor/office/doc.js','/vendor/office/deck.js','/vendor/office/book.js','/library-sheet.js','/vendor/fflate.js','/features/coord-documents.js','/vendor/ot-text.js','/coord-calc.js','/features/staff-todos.js','/features/staff-ui.js','/staff-calc.js','/styles/staff.css','/features/staff-signups.js']);
// PDF/ebook files (~2.1 MB, mostly pdf.js + its worker) are only installed once a device
// opens a PDF or ebook; the fetch handler then keeps them for offline reading, and later
// releases copy them over when unchanged. They stay in SHELL so release checks cover them.
const DEFERRED_SHELL=new Set(['/ebooks.js','/features/ebooks.js','/features/pdf-reader.js','/assets/pdfjs/5.7.284/pdf.min.mjs','/assets/pdfjs/5.7.284/pdf.worker.min.mjs','/assets/pdfjs/5.7.284/standard_fonts/FoxitSerif.pfb','/assets/pdfjs/5.7.284/standard_fonts/FoxitSerifBold.pfb','/assets/pdfjs/5.7.284/standard_fonts/LiberationSans-Regular.ttf','/assets/pdfjs/5.7.284/standard_fonts/LiberationSans-Bold.ttf','/assets/ebooks/himself.pdf']);
const shellFiles=[...SHELL,'/assets/rcv/books.json',...Array.from({length:66},(_,i)=>'/assets/rcv/'+i+'.json')];
const hashesPath='/shell-hashes.json';
// This release's hash of every shell file. A repair never reuses anything.
async function releaseHashes(){
  if(!version||repair)return null;
  try{
    const response=await fetch(new URL(hashesPath+'?v='+version,self.location.href),{cache:'no-store'});
    const hashes=response.ok?await response.json():null;
    return typeof hashes?.['/']==='string'?hashes:null;
  }catch{return null;}
}
// Copy files whose hash is unchanged from earlier release caches; return the paths still to download.
async function reuseUnchanged(cache,paths,hashes){
  if(!hashes)return paths;
  const left=new Set(paths);
  try{
    for(const key of (await caches.keys()).reverse()){
      if(!key.startsWith('atlcs-static-')||key===STATIC_CACHE||key.includes('-repair-')||!left.size)continue;
      const old=await caches.open(key);
      const before=await old.match(new URL(hashesPath,self.location.href).href).then(response=>response?.json()).catch(()=>null);
      if(!before)continue;
      await Promise.all([...left].map(async path=>{
        if(!hashes[path]||before[path]!==hashes[path])return;
        const url=new URL(path,self.location.href).href,response=await old.match(url);
        if(!response?.ok||response.redirected)return;
        await cache.put(url,response);
        left.delete(path);
      }));
    }
  }catch{/* Anything not copied is downloaded. */}
  return [...left];
}
async function fillAccountFiles(cache,hashes){
  const paths=shellFiles.filter(path=>accountAsset(path)&&!DEFERRED_SHELL.has(path));
  const missing=(await Promise.all(paths.map(async path=>(await cache.match(path))?null:path))).filter(Boolean);
  const download=await reuseUnchanged(cache,missing,hashes===undefined?await releaseHashes():hashes);
  await cache.addAll(download.map(path=>new Request(new URL(path,self.location.href),{cache:'reload',redirect:'error'})));
}
// Opening a chapter or song index reads several account files at once: share one sign-in check,
// and keep a signed-in answer for 30 seconds (a signed-out answer is never kept).
let signedInCheck,signedInUntil=0;
function signedIn(){
  if(Date.now()<signedInUntil)return Promise.resolve(true);
  signedInCheck??=fetch(new URL('/api/auth/status',self.location.href),{cache:'no-store'})
    .then(async res=>res.ok&&(await res.json()).signedIn===true)
    .then(value=>{if(value)signedInUntil=Date.now()+30000;return value;})
    .finally(()=>{signedInCheck=null;});
  return signedInCheck;
}
async function allowedCachedAsset(event){
  try{return await signedIn();}catch{
    const client=event.clientId&&await self.clients.get(event.clientId);
    if(!client)return false;
    return new Promise(resolve=>{
      const channel=new MessageChannel();
      const finish=value=>{clearTimeout(timer);channel.port1.close();resolve(value);};
      const timer=setTimeout(()=>finish(false),1500);
      channel.port1.onmessage=e=>finish(e.data===true);
      client.postMessage({type:'acs-offline-access'},[channel.port2]);
    });
  }
}
self.addEventListener('message',event=>{
  if(event.data?.type==='acs-cache-account-shell')event.waitUntil((async()=>{
    if(await signedIn())await fillAccountFiles(await caches.open(STATIC_CACHE));
  })().catch(()=>{}));
  if(event.data?.type==='acs-cache-staff-shell')event.waitUntil((async()=>{
    if(!version||!await signedIn())return;
    const cache=await caches.open(STATIC_CACHE);
    const missing=(await Promise.all([...STAFF_SHELL].map(async path=>(await cache.match(new URL(path,self.location.href).href))?null:path))).filter(Boolean);
    const download=await reuseUnchanged(cache,missing,await releaseHashes());
    await cache.addAll(download.map(path=>new Request(new URL(path,self.location.href),{cache:'reload',redirect:'error'})));
  })().catch(()=>{}));
});
async function checkShellVersion(){
  if(!version)return;
  const response=await fetch(new URL('/version.json',self.location.href),{cache:'no-store'});
  if(!response.ok||(await response.json()).version!==version)throw new Error('This shell version is no longer available.');
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
  // An old registration may be rechecked after a deploy. Keep it out of the active cache.
  await checkShellVersion();
  const cache=await caches.open(STATIC_CACHE);
  const hashes=await releaseHashes();
  const paths=await reuseUnchanged(cache,shellFiles.filter(path=>!accountAsset(path)&&!STAFF_SHELL.has(path)&&!DEFERRED_SHELL.has(path)),hashes);
  // Files this device already holds carry over when unchanged: Team files on a staff device, and the
  // signed-in files (Bible text, song indexes), whose reads are still checked when they are served.
  await reuseUnchanged(cache,[...STAFF_SHELL,...DEFERRED_SHELL,...shellFiles.filter(accountAsset)],hashes);
  await cache.addAll(paths.map(path=>new Request(new URL(path,self.location.href),{cache:'reload',redirect:'error'})));
  if(await signedIn())await fillAccountFiles(cache,hashes);
  // The next release compares its hashes with these.
  if(hashes)await cache.put(new URL(hashesPath,self.location.href).href,Response.json(hashes));
  await checkShellVersion();
  await self.skipWaiting();
})()));
// Preserve an old Bible cache if migration fails; do not block app activation.
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  try {
    for(const key of await caches.keys()) {
      if(!key.startsWith('atlcs-static-')||key===STATIC_CACHE)continue;
      try {
        if(key==='atlcs-static-v2') {
          const old=await caches.open(key),bible=await caches.open('atlcs-bible-v1');
          for(const req of await old.keys())if(new URL(req.url).pathname.startsWith('/assets/rcv/')) {
            const res=await old.match(req);if(res)await bible.put(req,res);
          }
        }
        await caches.delete(key);
      }catch{/* Retain the original cache on migration failure. */}
    }
  }catch{/* Storage availability must not block activation. */}
  await self.clients.claim();
})()));
const notificationPath=(path,title,tag)=>{
  if(path==='#admin'&&title==='Community access request')return '#admin/membership';
  if(path==='#admin'&&title==='New feedback')return '#admin/feedback';
  if(typeof path==='string'&&path.startsWith('#bible/plan/')){
    const match=/^#bible\/plan\/([^/]+)(?:\/(\d{4}-\d{2}-\d{2}))?$/.exec(path);
    try{
      if(match){
        const [,encoded,date]=match,plan=decodeURIComponent(encoded);
        if(encodeURIComponent(plan)===encoded&&/^(get-rooted|preset:.{1,80}|custom:[a-f0-9-]{36})$/u.test(plan)&&
          (!date||new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date)){
          // Earlier notifications stored the reading day in their tag.
          const priorDate=!date&&typeof tag==='string'&&/^reading-schedule-.*-(\d{4}-\d{2}-\d{2})-\d{2}:\d{2}$/.exec(tag)?.[1];
          if(priorDate&&new Date(priorDate+'T00:00:00Z').toISOString().slice(0,10)===priorDate)return path+'/'+priorDate;
          return path;
        }
      }
    }catch{/* Invalid plan links fall back to the inbox. */}
  }
  const allowed=/^#(?:(?:events|announcements|glimmers|play|glimmer-reports|albums)(?:\/[a-f0-9-]{36})?|albums\/[a-f0-9-]{36}\/[a-f0-9-]{36}|(?:messages|direct-message)(?:\/[a-f0-9-]{36}(?:\/[1-9]\d*)?)?|admin(?:\/(?:feedback|membership|messages)(?:\/[a-f0-9-]{36})?)?|admin-messages|feedback\/[a-f0-9-]{36}|staff\/(?:today|calendar(?:\/week\/[1-9]\d*)?|students\/[a-f0-9-]{36})|finance|profile|bible|home|notifications)$/;
  if(typeof path==='string')path=path.replace(/^#reels(?=\/|$)/,'#glimmers');
  return typeof path==='string'&&allowed.test(path)?path:'#notifications';
};
// Fetch the authoritative unread count, not an increment (pushes can be retried).
let badgeRequest=0;
async function refreshDeviceBadge() {
  const nav=self.navigator;
  if(typeof nav?.setAppBadge!=='function')return;
  const request=++badgeRequest;
  try {
    const res=await fetch(new URL('/api/notification-unread',self.location.href),{credentials:'same-origin',cache:'no-store',redirect:'error'});
    let total;
    if(res.status===401||res.status===403)total=0;
    else if(res.ok){const counts=await res.json();total=counts.deviceTotal??counts.total+(counts.announcements??0);}
    if(request!==badgeRequest||!Number.isSafeInteger(total)||total<0)return;
    if(total===0&&typeof nav.clearAppBadge==='function')await nav.clearAppBadge();
    else await nav.setAppBadge(total);
  }catch{/* Preserve the last badge if offline or unsupported. */}
}
self.addEventListener('push',event=>{
  let message;
  try { message=event.data?.json(); } catch {}
  const path=notificationPath(message?.path,message?.title,message?.tag);
  const title=typeof message?.title==='string'?message.title:'ACS';
  const body=typeof message?.body==='string'?message.body:'You have a new ACS notification.';
  const tag=typeof message?.tag==='string'?message.tag:'acs-update';
  const inboxId=typeof message?.inboxId==='string'&&/^[a-z0-9:-]{1,180}$/i.test(message.inboxId)?message.inboxId:null;
  const announcement=path.startsWith('#announcements');
  const type=/^#(?:messages|direct-message)(?:\/|$)/.test(path)?'acs-messages-changed':announcement?'acs-announcements-changed':'acs-notifications-changed';
  const options={body,icon:'assets/acs-icon.png',tag,data:{path,...(inboxId?{inboxId}:{})}};
  if(announcement)options.actions=[{action:'view-announcement',title:'View announcement'}];
  event.waitUntil(Promise.all([
    self.registration.showNotification(title,options),
    self.clients.matchAll({type:'window',includeUncontrolled:true}).then(windows=>{
      for(const client of windows)client.postMessage({type});
      if(!windows.some(client=>client.visibilityState==='visible'))return refreshDeviceBadge();
    }).catch(refreshDeviceBadge)
  ]));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const path=notificationPath(event.notification.data?.path,event.notification.title,event.notification.tag);
  const launch=new URL(self.registration.scope);
  launch.searchParams.set('acs-notification',path);
  launch.hash=path;
  const deliver=client=>new Promise(resolve=>{
    const channel=new MessageChannel();
    const finish=handled=>{
      clearTimeout(timer);
      channel.port1.close();
      resolve(handled);
    };
    const timer=setTimeout(()=>finish(false),1000);
    channel.port1.onmessage=event=>finish(event.data===true);
    try{client.postMessage({type:'acs-open-notification',path},[channel.port2]);}
    catch{finish(false);}
  });
  const open=async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const app=windows.find(client=>{
      const url=new URL(client.url);
      return url.origin===launch.origin&&(url.pathname===launch.pathname||url.pathname===launch.pathname+'index.html');
    });
    if(app){
      try{
        await app.focus();
        if(await deliver(app))return;
        if(await app.navigate(launch.href))return;
      }catch{/* The window may have closed or may still be starting. */}
    }
    const opened=await self.clients.openWindow(launch.href);
    if(opened&&new URL(opened.url).hash!==path)await deliver(opened);
  };
  const mark=async()=>{
    const inboxId=event.notification.data?.inboxId;
    if (typeof inboxId!=='string'||!/^[a-z0-9:-]{1,180}$/i.test(inboxId)) return;
    const response=await fetch(new URL('/api/inbox/status',self.location.href),{
      method:'POST',credentials:'same-origin',redirect:'error',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ids:[inboxId],read:true})
    });
    if (!response.ok) return;
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for (const client of windows) client.postMessage({type:'acs-notifications-changed'});
    await refreshDeviceBadge();
  };
  event.waitUntil(Promise.allSettled([open(),mark()]));
});
// Editor files carry their digest in the URL. Keep one verified copy of each across app releases.
// Opening a file during its early download joins that download.
const editorDownloads=new Map();
async function editorFile(req,u){
  const wanted=u.searchParams.get('v');
  let cache;
  try{
    cache=await caches.open('atlcs-editors-v1');
    const cached=await cache.match(req.url);
    if(cached)return [cached];
  }catch{}
  const active=editorDownloads.get(req.url);
  if(active){
    const joined=await active.catch(()=>{});
    if(joined)return [joined.clone()];
  }
  const started=fetch(req);
  editorDownloads.set(req.url,started);
  let res;
  try{res=await started;}
  catch(error){editorDownloads.delete(req.url);throw error;}
  if(!cache||res.status!==200||res.redirected){editorDownloads.delete(req.url);return [res];}
  // Leave the original unread, so a second reader can clone it until the copy is saved.
  const copy=res.clone();
  return [res.clone(),(async()=>{
    if(u.pathname.endsWith('.js')){
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await copy.clone().arrayBuffer()));
      if(!Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('').startsWith(wanted))return;
    }else if(!await cache.match(req.url.replace('.css?','.js?')))return;
    await cache.put(req.url,copy);
    for(const old of await cache.keys())if(old.url!==req.url&&new URL(old.url).pathname===u.pathname)await cache.delete(old);
  })().catch(()=>{}).finally(()=>{editorDownloads.delete(req.url);void res.body?.cancel().catch(()=>{});})];
}
// Cache only public static assets; never cache private API responses or uploaded media.

// Library files kept offline: the network first, then this device's copy. A kept copy is refreshed on each successful read.
async function libraryRead(req){
  const account=req.headers.get('X-ACS-Device-Account');
  const names=(await caches.keys()).filter(name=>name.startsWith('atlcs-library-offline-v1-')&&(!account||name.endsWith(account)));
  const caches_=names.length===1||account?await Promise.all(names.map(name=>caches.open(name))):[];
  try{
    const response=await fetch(req);
    if(response.ok)for(const cache of caches_)if(await cache.match(req.url))await cache.put(req.url,response.clone()).catch(()=>{});
    return response;
  }catch(error){
    for(const cache of caches_){const saved=await cache.match(req.url);if(saved)return saved;}
    throw error;
  }
}
// Files shared to ACS from another app wait in Cache Storage until the Library places them.
async function receiveShare(req){
  try{
    const form=await req.formData(),cache=await caches.open('atlcs-library-inbox-v1');
    for(const file of form.getAll('files'))if(file instanceof File&&file.size)
      await cache.put('/library-inbox/'+crypto.randomUUID(),new Response(file,{headers:{'Content-Type':file.type||'application/octet-stream','X-File-Name':encodeURIComponent(file.name),'X-Last-Modified':String(file.lastModified)}}));
  }catch{}
  return Response.redirect('/#library-inbox',303);
}
self.addEventListener('fetch',event=>{
  const req=event.request,u=new URL(req.url);
  if(req.method==='POST'&&u.origin===self.location.origin&&u.pathname==='/share-target'){event.respondWith(receiveShare(req));return;}
  if(req.method==='GET'&&u.origin===self.location.origin&&!req.headers.has('range')&&/^\/api\/staff\/library(?:\/[a-z0-9-]+)?$/.test(u.pathname)&&
    (u.pathname!=='/api/staff/library'||u.search==='?items=1')&&!/[?&](?:thumbnail|activity|comments|sharing|upload)=/.test(u.search)){event.respondWith(libraryRead(req));return;}
  if(req.method!=='GET'||u.origin!==self.location.origin||req.headers.has('range')||u.pathname.startsWith('/api/'))return;
  if(/^\/vendor\/editors\/[a-z]+\.(?:js|css)$/.test(u.pathname)&&/^[a-f0-9]{12}$/.test(u.searchParams.get('v')||'')){
    const file=editorFile(req,u);
    event.respondWith(file.then(([res])=>res));
    event.waitUntil(file.then(([,write])=>write,()=>{}));
    return;
  }
  // The reader verifies versioned book bytes before replacing the offline copy.
  if(u.pathname.startsWith('/assets/bible/')&&u.searchParams.has('revision'))return;
  if(!(/^\/(?:assets\/|(?:styles\/|features\/|vendor\/editors\/)?[^/]+\.(?:js|css|html|webmanifest)$)/.test(u.pathname)||u.pathname==='/'))return;
  let cacheWrite;
  const response=(async()=>{
    // Cache Storage may be unavailable (private browsing, quota, browser policy).
    if(accountAsset(u.pathname)&&!await allowedCachedAsset(event))return new Response('Sign in to use ACS.',{status:401,headers:{'Cache-Control':'no-store'}});
    let cache;
    try{cache=await caches.open(u.pathname.startsWith('/assets/bible/')?'atlcs-bible-versions-v1':STATIC_CACHE);}catch{}
    const appLaunch=req.mode==='navigate'&&(u.pathname==='/'||u.pathname==='/index.html');
    const repairedEntry=u.pathname==='/app.js'&&u.searchParams.has('acs-recovered');
    const shellAsset=Boolean(version)&&(appLaunch||shellPaths.has(u.pathname)&&(!u.search||repairedEntry));
    const bibleAsset=u.pathname.startsWith('/assets/rcv/')||u.pathname.startsWith('/assets/bible/');
    if(shellAsset||bibleAsset) {
      try{
        // Serve the canonical shell even for home-screen URLs with an alias or query.
        const cacheKey=appLaunch?'/':repairedEntry?'/app.js':null;
        const cached=await cache?.match(cacheKey?new URL(cacheKey,self.location.href).href:req);
        if(cached){
          if(shellAsset&&(appLaunch||/\.(?:js|css)$/.test(u.pathname))){
            // Let Cache Storage own these URLs across releases, including in WebKit.
            const headers=new Headers(cached.headers);
            headers.set('Cache-Control','no-store');
            return new Response(cached.body,{headers});
          }
          return cached;
        }
      }catch{}
    }
    // Other files (pictures, legal pages) show the saved copy at once and refresh it in the background.
    if(!shellAsset&&!bibleAsset&&!accountAsset(u.pathname)&&req.mode!=='navigate'){
      try{
        const saved=await cache?.match(req);
        if(saved){
          cacheWrite=fetch(req).then(res=>{
            if(res.status===200&&!res.redirected&&!/\b(?:private|no-store)\b/i.test(res.headers.get('cache-control')||''))return cache.put(req,res);
          }).catch(()=>{});
          return saved;
        }
      }catch{}
    }
    try{
      const res=await fetch(req);
      if(cache&&(!shellAsset||(STAFF_SHELL.has(u.pathname)||DEFERRED_SHELL.has(u.pathname))&&!u.search)&&res.status===200&&!res.redirected&&!/^(?:audio|video)\//i.test(res.headers.get('content-type')||'')&&
        !/\b(?:private|no-store)\b/i.test(res.headers.get('cache-control')||'')) {
        cacheWrite=cache.put(req,res.clone()).catch(()=>{});
      }
      return res;
    }catch(networkError){
      try{const cached=await cache?.match(req);if(cached)return cached;}catch{}
      if(u.pathname.startsWith('/assets/rcv/')) {
        for(const name of ['atlcs-bible-v1','atlcs-static-v2']) {
          try{const cached=await (await caches.open(name)).match(req);if(cached)return cached;}catch{}
        }
      }
      throw networkError;
    }
  })();
  event.respondWith(response);
  event.waitUntil(response.then(()=>cacheWrite,()=>{}));
});
