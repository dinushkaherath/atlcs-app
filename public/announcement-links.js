import {canonicalTeamRoute} from './team-routes.js';

// Rewrites renamed app addresses: legacy Glimmer links and #staff Team portal links.
export function canonicalGlimmerRoute(hash){
  return typeof hash==='string'?canonicalTeamRoute(hash.replace(/^#(?:reels?|glimmer)(?=\/|$)/,'#glimmers').replace(/^#new-reel$/,'#new-glimmer')):hash;
}

export const announcementPages=[
  ['Home','#home'],['Events','#events'],['Yearly calendar','#events/calendar'],
  ['Hear','#media'],['Bible reader','#bible'],['Songbase','#songs'],['Free ebooks','#ebooks'],
  ['Small groups','#groups'],['Glimmers','#glimmers'],['Browse Glimmers','#glimmers/browse'],
  ['Announcements','#announcements'],['Notifications','#notifications'],['More','#more'],
  ['Profile','#profile'],['Appearance','#settings']
];

const pageRoutes=new Set(announcementPages.map(([,route])=>route));
const itemRoute=/^#(?:events|announcements|play|collections|group|glimmers)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const otherItemRoute=/^#(?:songs\/[1-9]\d*|ebooks\/[a-z0-9-]+)$/;
const seriesRoute=/^#(?:series|collection)\/([\w.!~*'()%\-]+)$/;
const linkMarkup=/\[((?:\\[\\\[\]]|[^\[\]\\\r\n])+)\]\((<#[^\s<>]+>|#[^\s()<>]+)\)/g;

export function announcementRoute(hash) {
  hash=canonicalGlimmerRoute(hash);
  if (typeof hash!=='string') return null;
  if (pageRoutes.has(hash)||itemRoute.test(hash)||otherItemRoute.test(hash)) return hash;
  const series=seriesRoute.exec(hash);
  if (series) {
    try {return '#series/'+encodeURIComponent(decodeURIComponent(series[1]));}
    catch {return null;}
  }
  return null;
}

export function formatAnnouncementLink(label,route) {
  route=canonicalGlimmerRoute(route);
  const text=label.trim().replace(/\s+/g,' ').replace(/[\[\]\\]/g,'\\$&');
  return '['+text+']('+(route.includes('(')||route.includes(')')?'<'+route+'>':route)+')';
}

export function mapAnnouncementLinks(body,text,link) {
  let output='',position=0;
  for (const match of body.matchAll(linkMarkup)) {
    const route=announcementRoute(match[2].startsWith('<')?match[2].slice(1,-1):match[2]);
    if (!route) continue;
    const label=match[1].replace(/\\([\\\[\]])/g,'$1');
    output+=text(body.slice(position,match.index))+link(label,route);
    position=match.index+match[0].length;
  }
  return output+text(body.slice(position));
}

export const announcementPlainText=body=>mapAnnouncementLinks(body,text=>text,label=>label);
