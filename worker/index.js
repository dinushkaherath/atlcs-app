import {apiCacheControl,notModified} from './media-files.js';
export {LibraryLive} from "./library-live.js";
import {deliverNotificationEmails} from './notification-email.js';
import {queueOverdueEmails,runTimesheetReminders} from './staff-notifications.js';
import {adminOverview} from './admin-overview.js';
import {accountMfaRoute} from './account-mfa.js';
import {paymentSecurityRoute} from './payment-security.js';
import {financeRoute} from './finance.js';
import {shopRoute} from './shop.js';
import {givingRoute} from './giving.js';
import {assetLibrary,contributeAsset,pruneAssetTrash} from './asset-library.js';
import {adminMessages} from './admin-messages.js';
import {stripeWebhook,paymentSandboxRoute} from './stripe-payments.js';
import {recordUsage,usageReport} from './app-usage.js';
import {recordMediaAnalytics,mediaAnalyticsReport} from './media-analytics.js';
import {runHomeLive,homeLiveForRequest} from './youtube-live.js';
import {runYoutubeChannelSync} from './youtube-channels.js';
import {runYoutubeReplaySync} from './youtube-replays.js';
import { pruneOrphanViews } from './maintenance.js';
import { serveAsset } from './assets.js';
import { RequestError } from './common.js';
import {studyLibrary} from './study-library.js';
import { json } from './http.js';
import { session,accountRoute,accountDevices } from './accounts.js';
import {hasLink} from './library-access.js';
import { requireCommunityMembership,communityRequestRoute } from './community-membership.js';
import { resetEmailConfigured } from './email.js';
import { directMessageRoute,directMessageEmailRoute } from './direct-messages.js';
import { pruneRecordingUploads } from './recording-uploads.js';
import { drainMediaDeletions,pruneChatUploads } from './media-cleanup.js';
import { adminRoute,mediaCatalog,recordingObject,collectionArtworkObject } from './media.js';
import { songDetail, songLibrary, syncSongbaseBackend } from './songbase.js';
import { backupStatus,recordBackupStatus } from './backup-status.js';
import { publicAnnouncements,runScheduledReleases } from './releases.js';
import { reelObject,reelRoute } from './glimmers.js';
import { runEventReminders,runPushRetries,queuePush } from './notifications.js';
export { deliverPushRequest,runEventReminders } from './notifications.js';

import { groupRoute } from './groups.js';
import { eventRoute,pruneEventTrash } from './events.js';
import { profileRoute } from './profile.js';
import { feedbackStatus,submitFeedback } from './feedback.js';
import { preferenceRoute } from './preferences.js';
import { inboxVisibilityTimes,notificationSettingsRoute,visibleInboxFilter } from './notification-settings.js';
import {mediaDocuments} from './media-documents.js';
import { transcriptRoute } from './transcripts.js';
import { homePhotoDisplay,manageHomePhotos,publicHomePhotos } from './home-photos.js';
import { manageHomeScripture,publicHomeScripture } from './home-scripture.js';
import { manageMoreResources,publicMoreResources } from './more-resources.js';
import { importReadingSchedule,publicReadingSchedule,publicReadingPlans } from './reading-schedule.js';
import {planReminders,runPersonalReminders} from './personal-reminders.js';
import {deliverySettings} from './notification-delivery.js';
import {accountContent} from './account-content.js';
import {personalSongMedia,prunePersonalSongMedia} from './personal-song-media.js';
import {communitySongs} from './community-songs.js';
import {revivalTimer} from './revival-timer.js';
import { searchChats } from './chat-search.js';
import { listChatAttachments } from './chat-attachments.js';
import { publisherEbook } from './ebooks.js';

async function route(request,env,ctx,identity) {
  const {pathname}=new URL(request.url);
  const [, ,rawHandle,id,action]=pathname.split('/');
  const handle=rawHandle==='glimmers'?'reels':rawHandle;
  const method=request.method;
  const args=[request,env,ctx,identity,handle,id,action];
  if (handle==='auth'&&id==='status'&&!action&&method==='GET') {
    return json({signedIn:Boolean(identity.email),communityApproved:Boolean(identity.communityApproved)});
  }
  if (handle==='admin-messages'||(handle==='admin'&&id==='messages')) return adminMessages(request,env.DB,identity);
  if (handle==='community-request'&&!id) return communityRequestRoute(request,env.DB,identity,()=>queuePush(ctx,env,'community_requests',{sender:identity.userId},'Community access request','A new member is requesting access.','#admin/membership/'+identity.userId,'community-request-'+identity.userId));
  if (['message-unread','notification-unread'].includes(handle)&&!id&&method==='GET') {
    if(handle==='message-unread') requireCommunityMembership(identity);
    else if(!identity.email) throw new RequestError('Sign in to view unread notifications.',401);
    const user=identity.userId;
    const community=identity.communityApproved||identity.admin;
    const messageCounts=`(SELECT COUNT(*) FROM direct_messages m JOIN direct_conversations c ON c.id=m.conversation_id
      WHERE (c.first_user=? OR c.second_user=?) AND m.sender_id<>? AND m.read_at IS NULL AND m.deleted_at IS NULL) AS direct,
      (SELECT COUNT(*) FROM members u JOIN messages m ON m.group_id=u.group_id LEFT JOIN group_reads r ON r.group_id=u.group_id AND r.user_id=u.user_id
        WHERE u.user_id=? AND m.user_id<>? AND m.deleted_at IS NULL AND m.id>COALESCE(r.last_id,0)) AS groups`;
    const inboxCounts=`COUNT(*) AS notifications,COUNT(DISTINCT CASE WHEN path GLOB '#announcements/*' THEN path END) AS announcements,
      COUNT(CASE WHEN path NOT GLOB '#messages*' AND path NOT GLOB '#direct-message/*' THEN 1 END) AS other`;
    const counts=await env.DB.prepare('SELECT '+(community?messageCounts:'0 AS direct,0 AS groups')+
      (handle==='notification-unread'?','+inboxCounts+' FROM notification_inbox WHERE user_id=? AND read_at IS NULL'+visibleInboxFilter(identity):''))
      .bind(...(community?[user,user,user,user,user]:[]),...(handle==='notification-unread'?[user,...inboxVisibilityTimes()]:[])).first();
    const total=counts.direct+counts.groups;
    if(handle==='message-unread') return json({direct:counts.direct,groups:counts.groups,total});
    return json({total,announcements:counts.announcements,notifications:counts.notifications,deviceTotal:total+counts.other});
  }
  if (['groups','reels','direct-messages','chat-search','chat-attachments'].includes(handle)) requireCommunityMembership(identity);
  if (handle==='chat-search'&&!id&&method==='GET') return searchChats(request,env.DB,identity.userId);
  if (handle==='chat-attachments'&&!id&&!action&&method==='GET') return listChatAttachments(request,env.DB,identity);
  if (handle==='direct-messages') return directMessageRoute(request,env,ctx,identity,id,action);
  if (handle==='direct-message-email'&&!id) {
    requireCommunityMembership(identity);
    return directMessageEmailRoute(request,env.DB,identity.userId);
  }
  const bibleAsset=async filename=>{
    const assetRequest=new Request(new URL('/assets/rcv/'+filename+'.json',request.url));
    const response=await (env.ASSETS?env.ASSETS.fetch(assetRequest):serveAsset(assetRequest));
    if(!response.ok)throw new RequestError('The Bible text is unavailable. Try again.',503);
    return response.json();
  };
  if (handle==='groups') return groupRoute(...args,bibleAsset);
  if(handle==='account-mfa'&&!action)return accountMfaRoute(request,env,identity,id);
  if(handle==='payment-security'&&!action)return paymentSecurityRoute(request,env,identity,id);
  if (handle==='appointments'&&!action)return (await import('./staff-students.js')).studentAppointments(request,env.DB,identity,id);
  if(handle==='staff'&&id==='library')return (await import('./staff-library.js')).staffLibrary(request,env,identity,action,ctx);
  if (handle==='staff') return (await import('./staff.js')).staffRoute(request,env.DB,identity,notice=>
    queuePush(ctx,env,'staff_appointment',{user:notice.user_id,deliveryCategory:notice.category,inboxId:notice.inbox?notice.id:undefined},notice.title,notice.body,notice.path,notice.id));
  if (handle==='finance'&&id==='budget') return (await import('./finance-budget.js')).financeBudgetRoute(request,env.DB,identity);
  if (handle==='finance') return financeRoute(request,env,identity,id);
  if (handle==='shop') return shopRoute(request,env,identity,id,action);
  if (handle==='giving') return givingRoute(request,env,identity,id,action);
  if (handle==='payments'&&!action) return paymentSandboxRoute(request,env,identity,id);
  if (handle==='events') return eventRoute(...args);
  if (handle==='personal-preferences') return preferenceRoute(...args);
  if(handle==='push'&&id==='reading-plans'&&!action)return planReminders(request,env.DB,identity);
  if(handle==='push'&&id==='delivery'&&!action)return deliverySettings(request,env.DB,identity);
  if (['push','inbox','quiet-hours'].includes(handle)) return notificationSettingsRoute(...args);
  if (handle==='media-documents') return mediaDocuments(...args);
  if (handle==='transcripts') return transcriptRoute(...args);
  if(handle==='auth'&&id==='devices'&&!action&&method==='GET')return accountDevices(request,env,identity);
  if (handle==='auth'&&!action&&method==='POST'&&['interest','resend-signup-code','verify-signup','complete-signup'].includes(id)) return (await import('./signups.js')).signupRoute(request,env,identity,id);
  if (handle==='auth'&&!action&&method==='POST') return accountRoute(request,env,identity,id,ctx);
  if (handle==='admin'&&id==='overview'&&!action) return adminOverview(request,env.DB,identity);
  if (handle==='admin'&&id==='backup-status'&&!action&&method==='GET') return backupStatus(env,identity);
  if(handle==='admin'&&id==='assets')return assetLibrary(request,env,identity,action);
  if(handle==='gallery')return assetLibrary(request,env,identity,id,true);
  if(handle==='albums')return (await import('./shared-albums.js')).sharedAlbums(request,env,ctx,identity);
  if(handle==='asset-contributions')return contributeAsset(request,env,identity,id);
  if (handle==='admin'&&id==='home-photos'&&!action) return manageHomePhotos(request,env,identity,ctx);
  if (handle==='admin'&&id==='home-photos'&&action) return homePhotoDisplay(request,env,identity,action);
  if (handle==='admin'&&id==='more-resources'&&!action) return manageMoreResources(request,env.DB,identity);
  if(handle==='admin'&&id==='home-scripture'&&!action)return manageHomeScripture(request,env.DB,identity,bibleAsset);
  if(handle==='account-content'&&id&&!action)return accountContent(request,env.DB,identity,id,bibleAsset,ctx);
  if(handle==='personal-song-media'&&id&&action)return personalSongMedia(request,env,identity,id,action);
  if(handle==='community-songs')return communitySongs(request,env,identity,id,action);
  if(handle==='revival-timer'&&!id)return revivalTimer(request,env.DB,identity);
  if (handle==='admin'&&id==='reading-schedule'&&!action) {
    return importReadingSchedule(request,env.DB,identity,async()=>{
      const assetRequest=new Request(new URL('/assets/rcv/books.json',request.url));
      const response=await (env.ASSETS?env.ASSETS.fetch(assetRequest):serveAsset(assetRequest));
      if (!response.ok) throw new RequestError('The Bible book list is unavailable. Try again.',503);
      return response.json();
    });
  }
  if(handle==='admin'&&id==='app-usage'&&!action&&method==='GET')return usageReport(request,env.DB,identity);
  if(handle==='admin'&&id==='media-analytics'&&!action&&method==='GET')return mediaAnalyticsReport(request,env.DB,identity);
  if (handle==='admin') return adminRoute(request,env,ctx,identity,id,action);
  if (handle==='reels') {
    if (id==='content'&&action&&['GET','HEAD'].includes(method)) return reelObject(request,env,action,identity);
    return reelRoute(request,env,ctx,identity,id,action);
  }
  if (handle==='profile'&&!action) return profileRoute(request,env,identity,id,resetEmailConfigured(env));
  if (handle==='feedback'&&!action) return id?feedbackStatus(request,env.DB,identity,id):submitFeedback(request,env,ctx,identity);
  throw new RequestError('This endpoint could not be found.',404);
}
export default {
  async scheduled(controller,env) {
    const now=controller.scheduledTime??Date.now();
    if(controller.cron==='* * * * *'){
      // The existing five-minute trigger also covers reading, including during cron rollout.
      if(Math.floor(now/60000)%5!==0){
        // Uploaded videos of YouTube recordings move to Google Drive a few parts a minute, beside the reminders.
        // Originals of archived shared albums follow in the time left.
        const started=Date.now(),deadline=started+25_000;
        const moving=import('./media-drive.js').then(module=>module.moveRecordingsToDrive(env,started,{deadline})).catch(error=>console.warn('Moving recordings to Google Drive failed',error?.message))
          .then(()=>import('./album-drive.js')).then(module=>module.moveAlbumsToDrive(env,Date.now(),{deadline})).catch(error=>console.warn('Moving album originals to Google Drive failed',error?.message));
        const outcomes=await Promise.allSettled([runPersonalReminders(env,now,'reading'),runTimesheetReminders(env,now),runHomeLive(env,now)]);
        await deliverNotificationEmails(env,now);
        await moving;
        const failures=outcomes.filter(result=>result.status==='rejected');
        failures.forEach(result=>console.warn('Minute reminder/live check failed',result.reason?.message));
        if(failures.length)throw new Error('Minute scheduled tasks failed: '+failures.length);
      }
      return;
    }
    const hourBoundary=Math.floor(now/60000)%60<5;
    const tasks=[['scheduled releases',()=>runScheduledReleases(env,now)],['event reminders',()=>runEventReminders(env,now)],['push retries',()=>runPushRetries(env,now)],['media cleanup',async()=>{
      await pruneRecordingUploads(env,now);
      await pruneChatUploads(env.DB,now);
      if(hourBoundary&&env.MEDIA_BUCKET)await prunePersonalSongMedia(env.DB,now);
      await pruneAssetTrash(env.DB,now);
      await drainMediaDeletions(env);
      // Expired Glimmers remain in their authors' private archives.
    }],['rate-limit cleanup',()=>env.DB.prepare('DELETE FROM auth_attempts WHERE rowid IN (SELECT rowid FROM auth_attempts WHERE window<? LIMIT 500)').bind(Math.floor(now/600000)-6).run()],
    ['expired-session cleanup',()=>env.DB.prepare('DELETE FROM account_sessions WHERE rowid IN (SELECT rowid FROM account_sessions WHERE expires<=? LIMIT 500)').bind(now).run()],
    ['expired password resets',()=>env.DB.prepare('DELETE FROM password_resets WHERE rowid IN (SELECT rowid FROM password_resets WHERE expires<=? LIMIT 500)').bind(now).run()]];
    tasks.push(['event trash cleanup',()=>pruneEventTrash(env.DB,now)]);
    tasks.push(['payment checkout recovery',async()=>{const {runPaymentRecovery,runRecurringRecovery}=await import('./payment-recovery.js');await runPaymentRecovery(env,now);await runRecurringRecovery(env,now);}]);
    tasks.push(['Home YouTube live',()=>runHomeLive(env,now)]);
    tasks.push(['YouTube livestream replays',()=>runYoutubeReplaySync(env,now)]);
    tasks.push(['YouTube channel sync',()=>runYoutubeChannelSync(env,now)]);
    if(hourBoundary&&env.MEDIA_BUCKET?.list&&env.SONGBASE_BUCKET?.list)tasks.push(['storage inventory',async()=>{await (await import('./team-storage.js')).refreshStorage(env,now);}]);
    if(hourBoundary)tasks.push(['overdue email reminders',()=>queueOverdueEmails(env.DB,now)]);
    tasks.push(['Library search index',async()=>{await (await import('./library-search.js')).indexPending(env);}]);
    tasks.push(['Library trash retention',async()=>{await (await import('./library-organize.js')).purgeTrash(env,now);}]);
    tasks.push(['Library upload cleanup',async()=>{await (await import('./library-uploads.js')).pruneLibraryUploads(env,now);}]);
    tasks.push(['Shared album upload cleanup',async()=>{await (await import('./shared-albums.js')).pruneAlbumUploads(env,now);}]);
    tasks.push(['timesheet reminders',()=>runTimesheetReminders(env,now)]);
    tasks.push(['personal reminders',()=>runPersonalReminders(env,now)]);
    if(hourBoundary)tasks.push(['transient account state',()=>env.DB.batch([
      env.DB.prepare('DELETE FROM account_mfa_enrollment WHERE expires<=?').bind(now),
      env.DB.prepare('DELETE FROM account_security_events WHERE id IN (SELECT id FROM account_security_events WHERE created_at<? LIMIT 500)').bind(now-90*86400000),
      env.DB.prepare('DELETE FROM notification_claims WHERE created<?').bind(now-7*86400000),
      env.DB.prepare('DELETE FROM revival_timer WHERE updated<?').bind(now-7*86400000)
    ])]);
    if(hourBoundary)tasks.push(['orphaned Glimmer views',()=>pruneOrphanViews(env.DB)]);
    if(env.SONGBASE_BUCKET)tasks.push(['Songbase catalog sync',()=>syncSongbaseBackend(env,now)]);
    // Time-sensitive work runs together; housekeeping follows three at a time, so a tick does not
    // hand D1 twenty jobs at once while people are using the app.
    const urgent=new Set(['scheduled releases','event reminders','push retries','Home YouTube live','timesheet reminders','personal reminders']);
    const outcomes=new Array(tasks.length);
    const settle=index=>Promise.resolve().then(()=>tasks[index][1]()).then(value=>{outcomes[index]={status:'fulfilled',value};},reason=>{outcomes[index]={status:'rejected',reason};});
    const order=tasks.map((task,index)=>index);
    await Promise.all(order.filter(index=>urgent.has(tasks[index][0])).map(settle));
    const rest=order.filter(index=>!urgent.has(tasks[index][0]));
    await Promise.all(Array.from({length:3},async()=>{while(rest.length)await settle(rest.shift());}));
    await deliverNotificationEmails(env,now);
    outcomes.forEach((result,i)=>{
      if(result.status!=='rejected')return;
      const task=tasks[i][0];
      if(task==='Songbase catalog sync')console.error('Scheduled task failed: '+task,result.reason?.message);
      else console.error('Scheduled task failed: '+task);
    });
    if(outcomes.some(result=>result.status==='rejected'))throw new Error('One or more scheduled maintenance tasks failed');
  },
  async fetch(request,env,ctx) {
    // The app's service worker receives files shared to ACS. Without it, the files are lost, so say so in the app.
    if(request.method==='POST'&&new URL(request.url).pathname==='/share-target')return new Response(null,{status:303,headers:{Location:'/#library-inbox','Cache-Control':'no-store'}});
    const origin=request.headers.get('origin');
    const crossOriginWrite=!['GET','HEAD','OPTIONS'].includes(request.method)&&(request.headers.get('sec-fetch-site')==='cross-site'||(origin&&origin!==new URL(request.url).origin));
    const response=crossOriginWrite?json({error:'Cross-origin writes are not allowed.'},403):await handleRequest(request,env,ctx);
    let secured=new Response(response.body,response);
    if(new URL(request.url).pathname.startsWith('/api/'))secured.headers.set('Cache-Control',apiCacheControl(request,secured));
    if(new URL(request.url).pathname.startsWith('/api/')&&!/no-store/i.test(secured.headers.get('Cache-Control')))secured=notModified(request,secured);
    const ebook=new URL(request.url).pathname==='/assets/ebooks/himself.pdf'&&secured.headers.get('Content-Type')==='application/pdf';
    secured.headers.set('Permissions-Policy','geolocation=(), payment=()');
    if(new URL(request.url).protocol==='https:')secured.headers.set('Strict-Transport-Security','max-age=31536000');
    if(/^\/api\/(?:auth|account-mfa|profile|account-content|direct-messages|groups|chat-attachments|admin|staff|appointments|finance|payment-security|giving|shop)(?:\/|$)/.test(new URL(request.url).pathname))secured.headers.set('Cross-Origin-Resource-Policy','same-origin');secured.headers.set('X-Content-Type-Options','nosniff');secured.headers.set('Referrer-Policy','strict-origin-when-cross-origin');secured.headers.set('X-Frame-Options',ebook?'SAMEORIGIN':'DENY');
    if(secured.headers.get('Content-Type')?.includes('text/html'))secured.headers.set('Content-Security-Policy',"script-src 'self' https://www.youtube.com https://s.ytimg.com;  frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
    return secured;
  }
};
async function handleRequest(request,env,ctx) {
    const url=new URL(request.url);
  if (['GET','HEAD'].includes(request.method)&&['/signup','/signup/','/signup.html'].includes(url.pathname)) {
    return new Response(null,{status:302,headers:{Location:'/#signup','Cache-Control':'no-store'}});
  }
    let path;
    try{path=decodeURIComponent(url.pathname).replace(/\/{2,}/g,'/');}
    catch{return json({error:'Invalid path.'},400);}
    if(path.split('/').some(part=>part==='.'||part==='..'))return json({error:'Invalid path.'},400);
    const staticContent=/^\/assets\/(?:bible\/|rcv\/.*\.json$|ebooks\/|(?:bible-pronunciations|[a-z-]*song-index|[a-z-]*hymnal-index)\.json$)/.test(path);
    if (!url.pathname.startsWith('/api/')&&!staticContent) return env.ASSETS?env.ASSETS.fetch(request):serveAsset(request);
    let identity;
    let response;
    try {
      if(staticContent){
        if(!request.headers.get('cookie')?.includes('acs_account='))throw new RequestError('Sign in to use ACS.',401);
        if(!(await session(request,env)).email)throw new RequestError('Sign in to use ACS.',401);
        const asset=await (env.ASSETS?env.ASSETS.fetch(request):serveAsset(request));
        const privateAsset=new Response(asset.body,asset);
        privateAsset.headers.set('Cache-Control','private, no-store');
        return privateAsset;
      }
      // Reject ambiguous paths before routing, including ignored extra segments.
      if (!/^\/api\/[^/]+(?:\/[^/]+){0,2}$/.test(url.pathname)&&!/^\/api\/staff(?:\/[^/]+){0,5}$/.test(url.pathname)&&!/^\/api\/albums(?:\/[^/]+){0,4}$/.test(url.pathname)) throw new RequestError('This endpoint could not be found.',404);
      const ebookId=/^\/api\/ebooks\/([a-z0-9-]+)$/.exec(url.pathname)?.[1];
      if(ebookId&&request.method==='GET') return await publisherEbook(ebookId);
      if (!env.DB) throw new RequestError('The app database is unavailable.',503);
      const timesheetFeed=/^\/api\/staff\/calendar-feed\/([a-f0-9-]{36})\.ics$/.exec(url.pathname);
      if(timesheetFeed&&['GET','HEAD'].includes(request.method))return await (await import('./timesheet-calendar.js')).timesheetCalendar(env.DB,timesheetFeed[1],request.method);
      if(url.pathname==='/api/payments/webhook')return await stripeWebhook(request,env);
      if(url.pathname==='/api/backup-report'&&request.method==='POST')return await recordBackupStatus(request,env);
      identity=await session(request,env);
      const deviceAccount=request.headers.get('X-ACS-Device-Account');
      if(deviceAccount&&(!identity.email||deviceAccount!==identity.userId)){
        const error=new RequestError('This device account has changed. Sign in again.',401);error.code='ACCOUNT_CHANGED';throw error;
      }
      const entry=request.method==='GET'&&url.pathname==='/api/auth/status'||
        request.method==='POST'&&/^\/api\/auth\/(?:register|sign-in|request-password-reset|reset-password|interest|resend-signup-code|verify-signup|complete-signup)$/.test(url.pathname);
      // A shared link opens Library items for visitors who are not signed in.
      const libraryGuest=/^\/api\/staff\/library(?:\/(?:[a-f0-9-]{36}|live))?$/.test(url.pathname)&&hasLink(request);
      if(!identity.email&&!entry&&!libraryGuest){
        if(request.method==='GET'&&url.pathname==='/api/profile')return json({email:null,name:'',storageId:null,keyboardPromptPending:false,emailAvailable:resetEmailConfigured(env)});
        throw new RequestError('Sign in to use ACS.',401);
      }
      if (['GET','HEAD'].includes(request.method) && (url.pathname==='/api/studies'||url.pathname.startsWith('/api/study-pdf/'))) return await studyLibrary(request,env,url);
      const songId=/^\/api\/songs\/([1-9][0-9]{0,7})$/.exec(url.pathname)?.[1];
      if (songId&&request.method==='GET') return await songDetail(url.origin,songId,ctx);
      if (url.pathname==='/api/songbase-library'&&request.method==='GET') return await songLibrary(url,env);

      if (/^\/api\/media\/content\/[^/]+$/.test(url.pathname)&&['GET','HEAD'].includes(request.method)) {
        return await recordingObject(request,env,url.pathname.split('/').at(-1));
      }
      if (/^\/api\/media\/collection-art\/[^/]+$/.test(url.pathname)&&['GET','HEAD'].includes(request.method)) return await collectionArtworkObject(request,env.DB,url.pathname.split('/').at(-1));
      if(url.pathname==='/api/app-usage'&&request.method==='POST')return await recordUsage(request,env.DB);
      if(url.pathname==='/api/media-analytics'&&request.method==='POST')return await recordMediaAnalytics(request,env.DB);
      if (url.pathname==='/api/media' && request.method==='GET') return await mediaCatalog(env.DB,false,url.searchParams.get('all')==='1');
      if (url.pathname==='/api/reading-schedule'&&request.method==='GET') return await publicReadingSchedule(env.DB);
      if (url.pathname==='/api/reading-plans'&&request.method==='GET') return await publicReadingPlans(env.DB);
      if (url.pathname==='/api/home-live'&&request.method==='GET') return await homeLiveForRequest(env,ctx);
      if (url.pathname==='/api/home-scripture'&&request.method==='GET') return await publicHomeScripture(request,env.DB);
      if (url.pathname==='/api/more-resources'&&request.method==='GET') return await publicMoreResources(env.DB);
      const homePhoto=url.pathname.match(/^\/api\/home-photos(?:\/([^/]+))?$/);
      if(homePhoto&&['GET','HEAD'].includes(request.method))return await publicHomePhotos(request,env,homePhoto[1]);
      if (request.method==='GET'&&url.pathname==='/api/announcements') return await publicAnnouncements(env.DB,undefined,{popups:url.searchParams.get('view')==='popups'});
      if (request.method==='GET'&&/^\/api\/announcements\/[^/]+$/.test(url.pathname)) {
        return await publicAnnouncements(env.DB,url.pathname.slice('/api/announcements/'.length));
      }
      response=await route(request,env,ctx,identity);
    } catch(error) {
      if (error instanceof RequestError) response=json({error:error.message,...(error.code==='ACCOUNT_CHANGED'?{code:error.code}:{})},error.status);
      else {console.error(error);response=json({error:'The app service could not complete this request.'},500);}
    }
    const staffRoute=/^\/api\/(?:staff|appointments)(?:\/|$)/.test(url.pathname);
    if (staffRoute||identity?.cookie) {
      // A response passed through from a Durable Object (the Library's live streams) has immutable headers,
      // so change a copy. The body streams through unchanged.
      response=new Response(response.body,response);
      if (staffRoute) response.headers.set('Cache-Control',apiCacheControl(request,response,true));
      if (identity?.cookie) response.headers.append('Set-Cookie',identity.cookie);
    }
    return response;
}
