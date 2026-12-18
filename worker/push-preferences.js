export const pushDefaults={messages:true,announcements:true,media:false,reels:false,events:false};
export const pushCategories=Object.keys(pushDefaults);
export const adminPushCategories=['community_requests','feedback','glimmer_reports'];

export function pushOptions(row) {
  return Object.fromEntries(pushCategories.map(key=>[key,Boolean(row?.[key]??pushDefaults[key])]));
}
