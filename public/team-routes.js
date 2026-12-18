// Team portal addresses use the names shown in the app: #team for the Team tab, then
// today, lists (to do, students, events), coord (planning, calendar, library) and sheet.
// The staff code still works with its original section names, so the router translates
// each address to that form, and old #staff links (inbox rows, chat messages, bookmarks)
// are rewritten to the #team form when they are opened.

// Visible section name, then the internal one. Longer prefixes come first.
const sections=[
  ['sheet/team-template','calendar/team/template'],
  ['sheet/submissions','calendar/team'],
  ['sheet/person','calendar/sheet'],
  ['sheet','calendar'],
  ['coord','coor'],
  ['lists','list']
];

function swap(part,from,to){
  for(const pair of sections){
    const prefix=pair[from];
    if(part===prefix||part.startsWith(prefix+'/'))return pair[to]+part.slice(prefix.length);
  }
  return part;
}

// #team address part → the staff code's part.
export function internalTeamPart(part=''){
  return swap(String(part).replace(/^\/+/,''),0,1);
}

// The staff code's part → the #team address part.
export function teamPart(part=''){
  // The first Team page (#staff/team) became the Sheet's Submissions view.
  const internal=String(part).replace(/^\/+/,'').replace(/^team(?=\/|$)/,'calendar/team');
  return swap(internal,1,0);
}

export function teamHref(part=''){
  const path=teamPart(part);
  return '#team'+(path?'/'+path:'');
}

const teamAddress=/^#(?:staff|team)(?=[/?]|$)/;

// Rewrites #staff and non-canonical #team addresses to the #team form; other hashes are unchanged.
export function canonicalTeamRoute(hash){
  if(typeof hash!=='string'||!teamAddress.test(hash))return hash;
  const rest=hash.replace(teamAddress,'');
  const [path,query]=rest.split(/\?(.*)/s);
  const legacy=hash.startsWith('#staff');
  const internal=legacy?path.replace(/^\/+/,''):internalTeamPart(path);
  return teamHref(internal)+(query!==undefined?'?'+query:'');
}
