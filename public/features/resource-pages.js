// Stable app routes. Administrative and account-token destinations do not
// belong in shared resources; route access is still checked on navigation.
export const resourcePages=[
  ['Home','#home','home','Quick links'],
  ['Hear – Media','#media','headphones','Media'],
  ['All media','#all-media','headphones','Media'],
  ['Play history','#history','history','Media'],
  ['Downloads','#downloads','folder','Media'],
  ['Read – Bible','#bible','book','Spiritual resources'],
  ['Free ebooks','#ebooks','book','Spiritual resources'],
  ['Sing – Songs','#songs','music','Spiritual resources'],
  ['Find Small Groups','#groups','users','Community'],
  ['Messages','#messages','message','Community'],
  ['Upcoming events','#events','calendar','Events'],
  ['Events calendar','#events/calendar','calendar','Events'],
  ['Announcements','#announcements','trumpet','Events'],
  ['Gallery','#gallery','photo','Media'],
  ['Shared albums','#albums','photo','Media'],
  ['Contribute a photo or video','#asset-upload','plus','Media'],
  ['Glimmers','#glimmers/browse','video','Community'],
  ['Share a glimmer','#new-glimmer','plus','Community'],
  ['My Glimmer archive','#glimmer-archive','video','Community'],
  ['Notifications','#notifications','bell','Community'],
  ['Profile','#profile','profile','Account & support'],
  ['Message admins','#admin-messages','message','Account & support'],
  ['Feedback','#feedback','edit','Account & support'],
  ['Appearance and storage','#settings','settings','Account & support'],
  ['My Library','#library','heart','Quick links']
];
export function resourceKey(value){
  const href=String(value??'').trim().replace(/^#(?:reels?|glimmer)(?=\/|$)/,'#glimmers').replace(/^#new-reel$/,'#new-glimmer');
  return href==='#glimmers'?'#glimmers/browse':href;
}
export const resourcePage=href=>resourcePages.find(([,route])=>route===resourceKey(href));
export function resourceSection(link){
  const saved=link.section?.trim()||resourcePage(link.href)?.[3];
  if(saved)return saved;
  if(/^https:\/\/(?:www\.)?(?:youtube\.com|instagram\.com)\//i.test(link.href))return 'Social media';
  return 'Other resources';
}
export function groupResources(links){
  const sections=new Map();
  for(const link of links){
    const name=resourceSection(link);
    if(!sections.has(name))sections.set(name,[]);
    sections.get(name).push(link);
  }
  return [...sections];
}
