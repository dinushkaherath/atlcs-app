import {internalTeamPart} from './team-routes.js';
// Only these labels may leave the browser. Route parameters can contain private identifiers.
const groups={
  Home:'home seven-minutes',
  Hear:'media all-media play series collection collections history downloads',
  Read:'bible chapter ebooks studies bible-fullscreen reading-plan-editor verse-dialog',
  Sing:'songs song song-fullscreen chord-chart-dialog',
  More:'more events event calendar rsvp appointments finance shop giving library files library-inbox gallery albums asset-upload groups new-group group invite messages group-chat direct-message chat-attachments notifications announcements admin-messages feedback glimmers glimmer-viewer glimmer-archive new-glimmer',
  Team:'staff staff-today staff-calendar staff-template staff-team staff-list staff-students staff-events staff-todo staff-coor staff-settings staff-summary staff-sheet staff-archive',
  Account:'profile settings reset-password',
  Administration:'admin glimmer-reports admin-overview admin-users admin-more-resources admin-events admin-announcements admin-announcement-editor admin-app-usage admin-media-analytics admin-assets admin-media admin-collections admin-home-photos admin-home-scripture admin-reading-schedule admin-media-editor admin-bulk-upload admin-youtube-channel admin-reports admin-backups admin-admin-messages admin-feedback',
  Shared:'photo-viewer pdf-dialog search-dialog keyboard-help-dialog'
};
export const usagePages=new Map(Object.entries(groups).flatMap(([group,keys])=>keys.split(' ').map(key=>[key,group])));
// Team pages are reported by the names shown in the app.
const teamNames={staff:'Team','staff-today':'Team · Today','staff-calendar':'Team · Sheet','staff-template':'Team · Sheet template','staff-team':'Team · Submissions',
  'staff-list':'Team · Lists','staff-students':'Team · Students','staff-events':'Team · Events','staff-todo':'Team · To do','staff-coor':'Team · Coord',
  'staff-settings':'Team · Sheet settings','staff-summary':'Team · Sheet summary','staff-sheet':'Team · Shared sheet','staff-archive':'Team · Past terms'};
const names={...teamNames,media:'Hear',bible:'Read',songs:'Sing',chapter:'Bible reading',song:'Song lyrics',play:'Recording',calendar:'Event calendar',rsvp:'Event RSVP form','verse-dialog':'Verse tools','reading-plan-editor':'Reading plan editor','pdf-dialog':'PDF reader','chord-chart-dialog':'Chord chart'};
export function usageLabel(key){
  return names[key]??key.replaceAll('-',' ').replace(/^./,letter=>letter.toUpperCase());
}
export function usagePage(page,part=''){
  // #team addresses count under the original staff keys, so earlier reports stay comparable.
  if(page==='team'){page='staff';part=internalTeamPart(part);}
  if(!usagePages.has(page))return null;
  if(page==='staff'){
    const [area,sub]=part.split('/');
    const tab='staff-'+(area==='calendar'&&['team','settings','summary','sheet','archive','template'].includes(sub)?sub:area||'today');
    return usagePages.has(tab)?tab:page;
  }
  if(!part)return page;
  if(page==='events')return part==='calendar'?'calendar':'event';
  if(page==='glimmers')return part==='browse'?page:'glimmer-viewer';
  return ({songs:'song',bible:'chapter',messages:'group-chat'})[page]??page;
}
