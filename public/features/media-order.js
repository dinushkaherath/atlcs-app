export const collectionEntryLimit=1000;

export const mediaSortOptions=[
  ['newest','Newest first'],['oldest','Oldest first'],['title_asc','Title A–Z'],['title_desc','Title Z–A']
];

export function sortMedia(items,mode) {
  const newest=(a,b)=>b.created-a.created||a.id.localeCompare(b.id);
  const title=(a,b)=>a.title.localeCompare(b.title,undefined,{sensitivity:'base',numeric:true});
  const compare={
    newest,
    oldest:(a,b)=>a.created-b.created||a.id.localeCompare(b.id),
    title_asc:(a,b)=>title(a,b)||newest(a,b),
    title_desc:(a,b)=>title(b,a)||newest(a,b),
    manual:(a,b)=>(a.sortOrder??0)-(b.sortOrder??0)||newest(a,b)
  };
  return Object.hasOwn(compare,mode)?items.slice().sort(compare[mode]):items;
}
