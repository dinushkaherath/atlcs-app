export const hymnalBooks=Object.freeze({english:'english_hymnal',deutsch:'german_hymnal',español:'spanish_hymnal',português:'hinos',nederlands:'liedboek',繁體中文:'chinese_hymnal',한국어:'korean_hymnal',français:'french_hymnal'});
export function hymnalDestination(part){
  const m=/^hymnal\/([a-z_]+)\/([1-9]\d{0,7})$/.exec(part);
  return m&&Object.values(hymnalBooks).includes(m[1])?{book:m[1],number:m[2]}:null;
}

export function songLanguageLabel(language){
  if(/^e\/k$/i.test(language))return 'E/K';
  return language?.replace(/(^|[\s-])\p{Ll}/gu,initial=>initial.toLocaleUpperCase());
}

// Songbase lists the same song in other languages as `language_links`.
export function songLinks(value){
  return Array.isArray(value)?[...new Set(value.filter(id=>Number.isSafeInteger(id)&&id>0))].slice(0,40):[];
}

// Shared validation and merging for browser and Worker Songbase synchronization.
// `linked` marks a catalog whose songs all carry their language links (`links`);
// catalogs saved before links were kept lack it and are replaced by a full copy.
export function mergeSongbase(previous,data){
  const cursor=Date.parse(data?.data_updated_between?.[1]);
  if(!Number.isSafeInteger(cursor)||cursor<=0||cursor<(previous?.cursor||0)||!Array.isArray(data?.songs)||!Array.isArray(data?.destroyed?.songs)||!Number.isSafeInteger(data?.songCount)||data.songCount<1)throw Error('Invalid Songbase update');
  const songs=new Map((previous?.songs||[]).map(song=>[song.id,song]));
  for(const song of data.songs){
    if(!Number.isSafeInteger(song.id)||song.id<1||typeof song.title!=='string'||typeof song.lang!=='string'||typeof song.lyrics!=='string')throw Error('Invalid Songbase song');
    const links=songLinks(song.language_links??song.links).filter(id=>id!==song.id);
    songs.set(song.id,{id:song.id,title:song.title,lang:song.lang,lyrics:song.lyrics,...(links.length?{links}:{})});
  }
  for(const id of data.destroyed.songs){if(!Number.isSafeInteger(id))throw Error('Invalid deleted song');songs.delete(id);}
  if(songs.size!==data.songCount)throw Error('Incomplete Songbase library');
  // Book entries map song IDs to printed hymnal numbers, not the reverse.
  const books=new Map((previous?.books||[]).map(book=>[book.id,book]));
  if(Array.isArray(data.books)){
    for(const book of data.books){
      if(!Number.isSafeInteger(book.id)||typeof book.slug!=='string'||!book.songs||typeof book.songs!=='object'||Array.isArray(book.songs))throw Error('Invalid Songbase book');
      books.set(book.id,{id:book.id,slug:book.slug,songs:book.songs});
    }
    for(const id of data.destroyed.books||[])books.delete(id);
  } else if(previous?.books)throw Error('Missing Songbase book update');
  // Upstream answers always carry links; a stored full copy says whether it does.
  const linked=(data.fullSnapshot?data.linked===true:true)&&(!previous||previous.linked===true);
  return {cursor,songs:[...songs.values()],...(Array.isArray(data.books)?{books:[...books.values()]}:{}),...(linked?{linked}:{})};
}
