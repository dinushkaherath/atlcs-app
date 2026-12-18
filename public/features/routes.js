import {renderHome,renderMore} from './home.js';
import {renderSettings} from './theme.js';
import {checkForUpdate} from './updates.js';
import {downloadsView} from '../offline-media.js';
import {empty,heading,linkButton,icon} from '../ui.js';

import {bindCommunityAccess} from './community-common.js';

const communityPages=new Set(['groups','new-group','group','invite','messages','direct-message','chat-attachments','asset-upload','glimmers','new-glimmer','glimmer-archive','glimmer-reports']);
export const isCommunityPage=page=>communityPages.has(page);

export function renderCommunityGate(view,status,onApproved) {
  if(!status.signedIn){
    view.innerHTML=heading('Community access')+empty('Sign in or create an account to use this feature.',linkButton('Open Profile','#profile','primary','profile')+linkButton('Message admins','#admin-messages','outline','message'));
    return;
  }
  view.innerHTML=heading('Community access')+'<div class="empty"><p data-access-state role="status">Checking access…</p><button type="button" class="button primary" data-access-request hidden>'+icon('profile')+'Request access</button><button type="button" class="button outline" data-access-refresh hidden>Check status</button></div>'+linkButton('Message admins','#admin-messages','outline','message');
  return bindCommunityAccess(view,{requestMessage:'Request community access. An ACS administrator will review your request.',onApproved});
}

// One name per staff section, shared by the page heading, breadcrumb and tab title.
export function staffSectionLabel(part=''){
  const [tab,item]=part.split('/');
  if(tab==='calendar'&&item==='team')return part.split('/')[2]==='template'?'Team template':'Submissions';
  return tab==='list'||tab==='todo'||tab==='students'||tab==='events'?'Lists':tab==='coor'?item==='library'?'Team Library':'Coordination':tab==='today'||!tab?'Today':'Timesheet';
}

// Rapid staff tab changes can arrive while WebKit is still evaluating the first import.
let staffModule;
function loadStaff(){
  return staffModule??=import('./staff.js').catch(error=>{
    staffModule=undefined;
    throw error;
  });
}

async function loadView(view,load,render,label) {
  const status=document.createElement('p');
  status.dataset.routeLoading='';
  status.className='ux-loading-skeleton';
  status.setAttribute('role','status');
  status.textContent=label?'Loading '+label.toLowerCase()+'…':'Loading page…';
  view.replaceChildren(status);
  if(label)status.insertAdjacentHTML('beforebegin',heading(label));
  const active=()=>status.parentNode===view&&view.isConnected&&!view.hidden;
  let feature;
  try{feature=await load();}
  catch{
    if(active()){
      view.innerHTML=empty('This page could not load.','<button type="button" class="button primary">Reload ACS</button>');
      view.querySelector('button').onclick=()=>location.reload();
    }
    return;
  }
  if(active())return render(feature);
}

export function renderRoute(page,view,part,item,context){
 const {store,media,player,after,loadMedia}=context;
 switch(page){
  case 'home': return renderHome(view,media.homePlayback,player);
  case 'events':
   if(/^stats(?:\/|$)|^[^/]+\/(?:roll-call|stats)$/.test(part))return loadView(view,()=>import('./event-manage.js'),m=>m.renderEventTool(view,part));
   return loadView(view,()=>import('./events.js'),m=>m.eventsView(view,{calendar:part==='calendar',eventId:part}));
  case 'appointments': return loadView(view,()=>import('./appointments.js'),m=>m.renderAppointments(view,part));
  case 'staff': {
   const label=staffSectionLabel(part);
   return loadView(view,loadStaff,m=>m.renderStaff(view,part,label),label);
  }
  case 'finance':
   if(part==='budget'||part.startsWith('budget/'))return loadView(view,()=>import('./finance-budget.js'),m=>m.renderFinanceBudget(view,part),'Annual budget');
   return loadView(view,()=>import('./finance.js'),m=>m.renderFinance(view,part));
  case 'shop': return loadView(view,()=>import('./shop.js'),m=>m.renderShop(view,part));
  case 'giving': return loadView(view,()=>import('./giving.js'),m=>m.renderGiving(view,part));
  case 'more': return renderMore(view);
  case 'library': return loadView(view,()=>import('./personal-library.js'),m=>m.renderLibrary(view,{store,player,loadMedia}));
  // Files shared to ACS or opened with it go to the Library, which offers to place them.
  case 'library-inbox': location.replace(document.querySelector('#mobile-nav [data-tab=staff]')?'#team/coord/library':'#files');return;
  case 'files': return loadView(view,()=>import('./shared-files.js'),m=>m.renderSharedFiles(view,part),'Shared files');
  case 'gallery': return loadView(view,()=>import('./asset-library.js'),m=>m.bindAssetLibrary(view,{gallery:true})());
  case 'albums': return loadView(view,()=>import('./shared-albums.js'),m=>m.renderAlbums(view,part),'Shared albums');
  case 'asset-upload': return loadView(view,()=>import('./asset-library.js'),m=>m.renderAssetUpload(view));
  case 'settings': return renderSettings(view);
  case 'media': media.renderMedia(view);return;
  case 'all-media': return media.renderAllMedia(view);
  case 'downloads': player.pause();return downloadsView(view,player);
  case 'history': view.innerHTML=media.history();return;
  case 'bible': return loadView(view,()=>import('./bible.js'),m=>m.reading(view,part,{searchPhrase:window.history.state?.searchPhrase}));
  case 'studies': return loadView(view,()=>import('./studies.js'),m=>m.studies(view,part));
  case 'ebooks': return loadView(view,()=>import('./ebooks.js'),m=>m.renderEbooks(view,part));
  case 'songs': return loadView(view,()=>import('./songs.js'),m=>m.songsView(view,part,{searchPhrase:window.history.state?.searchPhrase}));
  case 'groups': return loadView(view,()=>import('../groups.js'),m=>m.renderGroups(view,part));
  case 'new-group': return loadView(view,()=>import('../groups.js'),m=>m.renderGroupBuilder(view,{chat:part==='chat',part}));
  case 'group':
  case 'invite': location.replace('#messages/'+part);return;
  case 'messages': return loadView(view,()=>import('./messages.js'),m=>m.renderMessages(view,part,{openChatDraft:context.openChatDraft}));
  case 'chat-attachments': return loadView(view,()=>import('./chat-attachments.js'),m=>m.renderChatAttachments(view,part));
  case 'direct-message': {
   const [id,anchorMessage]=part.split('/');
   return loadView(view,()=>import('./direct-messages.js'),m=>m.renderConversation(view,id,{anchorMessage,openChatDraft:context.openChatDraft}));
  }
  case 'notifications': return loadView(view,()=>import('./notifications.js'),m=>m.renderNotifications(view,part));
  case 'announcements': return loadView(view,()=>import('./announcements.js'),m=>m.renderAnnouncements(view,part));
  case 'profile': return loadView(view,()=>import('./profile.js'),m=>m.renderProfile(view,{updateContinue:media.updateContinue,checkForUpdate}));
  case 'admin-messages': return loadView(view,()=>import('./admin-messages.js'),m=>m.renderAdminContact(view));
  case 'feedback': return loadView(view,()=>import('./profile.js'),m=>part?m.renderFeedbackStatus(view,part):m.renderFeedbackSubmission(view));
  case 'reset-password': return loadView(view,()=>import('./account.js'),m=>m.renderPasswordReset(view));
  case 'admin': return loadView(view,()=>import('../admin.js'),m=>m.renderAdmin(view,loadMedia));
  case 'glimmers': return loadView(view,()=>import('./glimmers.js'),m=>m.renderGlimmer(view,item,{...context,part}));
  case 'glimmer-archive': return loadView(view,()=>import('./glimmers.js'),m=>m.renderGlimmerList(view,true));
  case 'glimmer-reports': return loadView(view,()=>import('./glimmers.js'),m=>m.renderGlimmerList(view,false,part));
  case 'new-glimmer': return loadView(view,()=>import('../reels.js'),m=>m.renderReelComposer(view,store.catalog,loadMedia,'#glimmers/browse'));
  case 'collection':
  case 'series': return media.renderCollection(view,store.collections.find(c=>c.id===part));
  case 'collections': return media.renderCuratedCollection(view,store.curatedCollections.find(c=>c.id===part));
  case 'play': return media.renderPlay(view,after,item);
  default: view.innerHTML=empty('This page could not be found.',linkButton('Go home','#home'));
 }
}
