import {domainEndings} from './domain-endings.js';
import {hymnalDestination} from './songbase-data.js';
import {canonicalGlimmerRoute} from './announcement-links.js';
import {internalTeamPart} from './team-routes.js';
export {canonicalGlimmerRoute};
import {bibleTranslations} from './bible-translations.js';

const item=/^#(?:events|announcements|play|collections|group|invite|glimmers)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const eventTool=/^#events\/(?:stats|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/(?:roll-call|stats))$/;
const catalogItem=/^#(?:songs\/(?:[1-9]\d{0,7}|community\/[0-9a-f]{32})|ebooks\/[a-z0-9-]+)$/;
const series=/^#(?:series|collection)\/([\w.!~*'()%\-]+)$/;
const passage=/^([a-z]+)\/(0|[1-9]\d?)\/([1-9]\d{0,2})\/([1-9]\d{0,2}(?:,[1-9]\d{0,2}){0,175})$/;

export function biblePassage(part){
  const match=passage.exec(part);
  if(!match||!Object.hasOwn(bibleTranslations,match[1])||Number(match[2])>=66)return null;
  return {translation:match[1],book:Number(match[2]),chapter:Number(match[3]),verses:match[4].split(',').map(Number).sort((a,b)=>a-b)};
}

// Reading reminder links name a plan and its scheduled calendar day, not the tap date.
export function readingPlanDestination(part){
  if(typeof part!=='string')return null;
  const match=/^plan\/([^/]+)(?:\/(\d{4}-\d{2}-\d{2}))?$/.exec(part);
  if(!match)return null;
  const [,encoded,date]=match;
  try{
    const plan=decodeURIComponent(encoded);
    if(encodeURIComponent(plan)!==encoded||!/^(get-rooted|preset:.{1,80}|custom:[a-f0-9-]{36})$/u.test(plan))return null;
    if(date&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)return null;
    return {plan,date:date??null};
  }catch{return null;}
}

const staffId='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const budgetRoute=new RegExp('^#finance/budget(?:/'+staffId+')?$');
// Library items shared outside staff, and links that open them.
const filesRoute=new RegExp('^#files(?:/(?:'+staffId+'|shared|recent|s/[A-Za-z0-9_-]{32}))?$');
const albumRoute=new RegExp('^#albums(?:/'+staffId+'(?:/'+staffId+')?)?$');
const staffWeek='[1-9][0-9]?';
const staffPages=/^#staff\/(?:today(?:\/team)?|list|events|calendar(?:\/(?:now|settings|summary|template|team(?:\/template)?))?|team(?:\/template)?|students(?:\/options|\/check-ins-(?:7|14|21|28))?|todo|coor(?:\/links|\/calendar(?:\/today)?|\/library(?:\/(?:recent|hear|trash))?)?)$/;
const staffRecords=[
  `(?:students|todo|coor/project|coor/links|coor/library|calendar/team)/${staffId}`,
  `coor/project/${staffId}/(?:notes|learnings)`,
  `calendar/(?:week|summary|template|settings)/${staffWeek}`,
  `calendar/sheet/${staffId}/${staffWeek}/${staffId}(?:/${staffId})?`
].map(path=>new RegExp('^#staff/'+path+'$'));

export function itemRoute(hash){
  hash=canonicalGlimmerRoute(hash);
  if(typeof hash!=='string')return null;
  if(/^#team(?:\/|$)/.test(hash)){
    // Check the Team address in the staff code's section names, then return the #team form.
    const internal='#staff/'+internalTeamPart(hash.slice(5).replace(/^\//,''));
    if(staffPages.test(internal)||staffRecords.some(pattern=>pattern.test(internal)))return hash;
  }
  if(budgetRoute.test(hash))return hash;
  if(filesRoute.test(hash))return hash;
  if(albumRoute.test(hash))return hash;
  if(item.test(hash)||eventTool.test(hash)||catalogItem.test(hash)||hash.startsWith('#songs/')&&hymnalDestination(hash.slice(7))||hash.startsWith('#bible/')&&biblePassage(hash.slice(7)))return hash;
  const match=series.exec(hash);
  if(match){
    try{return '#series/'+encodeURIComponent(decodeURIComponent(match[1]));}
    catch{return null;}
  }
  return null;
}

export function itemURL(hash,origin){
  const route=itemRoute(hash);
  if(!route)return null;
  const fragment=route.startsWith('#series/')?route.replace(/[.!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase()):route;
  return new URL('/'+fragment,origin).href;
}

function pastedRoute(value,origin){
  if(value.startsWith('#'))return itemRoute(value);
  try{
    const url=new URL(value);
    if(url.origin===origin&&!url.username&&!url.password&&['/','/index.html'].includes(url.pathname))return itemRoute(url.hash);
  }catch{}
  return null;
}

export function lookupItemRoute(value,origin=globalThis.location?.origin){
  const term=value.trim(),route=pastedRoute(term,origin);
  if(route)return route;
  try{
    const url=new URL(term);
    if(url.protocol!=='https:'||url.hostname!=='songbase.life'||url.port||url.username||url.password)return null;
    const m=/^\/([1-9]\d{0,7})\/?$/.exec(url.pathname);
    if(m)return '#songs/'+m[1];
    const b=/^\/([a-z_]+)\/([1-9]\d{0,7})\/?$/.exec(url.pathname);
    if(b&&hymnalDestination('hymnal/'+b[1]+'/'+b[2]))return '#songs/hymnal/'+b[1]+'/'+b[2];
  }catch{}
  return null;
}

function httpURL(value){
  if(!/^https?:\/\//i.test(value)||/\s/.test(value))return null;
  try{
    const url=new URL(value);
    return url.username||url.password?null:url;
  }catch{return null;}
}

function webAddress(token){
  if(/^https?:\/\//i.test(token))return httpURL(token)?.href;
  const host=token.split(/[:/?#]/,1)[0];
  if(!/^(?:[\p{L}\p{M}\p{N}-]+\.)+[\p{L}\p{M}\p{N}-]+$/u.test(host))return null;
  const url=httpURL('https://'+token);
  return url&&domainEndings.has(url.hostname.split('.').at(-1))?url.href:null;
}

export function plainTextLinks(text,resolve=webAddress){
  const links=[];
  const candidates=/(?:\bhttps?:\/\/|(?<![^\s([<{"'“‘])(?:#|[\p{L}\p{M}\p{N}-]+\.))[^\s<>"“”‘’]+/giu;
  for(const match of text.matchAll(candidates)){
    const trimEnd=value=>value.replace(/[.,;:!?\]}']+$/,'');
    let token=trimEnd(match[0]);
    while(token.endsWith(')')&&(token.match(/\)/g)?.length??0)>(token.match(/\(/g)?.length??0))token=trimEnd(token.slice(0,-1));
    const href=resolve(token);
    if(href){
      const start=match.index;
      links.push({start,end:start+token.length,href});
    }
  }
  return links;
}


export function messageItemLinks(text,origin){
  return plainTextLinks(text,token=>pastedRoute(token,origin));
}

// Named links use a plain-text representation so existing drafts, edits and
// offline messages can round-trip without a separate formatting payload.
export function chatLinkTarget(value,origin){
  return pastedRoute(value,origin)??httpURL(value)?.href??null;
}

export function namedChatLink(label,value,origin){
  const href=chatLinkTarget(value.trim(),origin);
  const title=label.trim().replace(/\s+/g,' ');
  if(!title||!href)return null;
  const destination=href.startsWith('#')&&origin?itemURL(href,origin):href;
  return '['+title.replace(/[\\\[\]]/g,'\\$&')+']('+destination.replace(/[()]/g,char=>char==='('? '%28':'%29')+')';
}

export function messageChatLinks(text,origin){
  const named=[];
  for(const match of text.matchAll(/\[((?:\\[\\\[\]]|[^\\\[\]\r\n])+)\]\(([^\s()]+)\)/g)){
    const href=chatLinkTarget(match[2],origin);
    if(href)named.push({start:match.index,end:match.index+match[0].length,href,label:match[1].replace(/\\([\\\[\]])/g,'$1')});
  }
  const plain=plainTextLinks(text,token=>pastedRoute(token,origin)||webAddress(token));
  return [...named,...plain.filter(link=>!named.some(item=>link.start<item.end&&link.end>item.start))];
}

export function chatLinkPreview(text,origin){
  let cursor=0,result='';
  for(const link of messageChatLinks(text,origin).filter(link=>link.label!==undefined)){
    result+=text.slice(cursor,link.start)+link.label;
    cursor=link.end;
  }
  return result+text.slice(cursor);
}
