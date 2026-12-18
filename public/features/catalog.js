import {canonicalGlimmerRoute} from '../item-links.js';
import {youtubeId} from '../youtube.js';
import {api} from '../api.js';
import {sortMedia} from './media-order.js';

export function glimmerIsActive(item,now=Date.now()){
  return (!Number.isFinite(item.created)||item.created+86400000>now)&&(!item.expires||item.expires>now);
}

export function glimmerAuthorKey(item){
  return item.community?'member:'+(item.authorId||item.id):'acs';
}

// Posts within each author always play oldest first, even when timestamps overlap.
export function glimmerAuthorGroups(reels,order){
  const groups=new Map();
  for(const item of reels.filter(item=>glimmerIsActive(item)).sort((a,b)=>a.created-b.created)){
    const key=glimmerAuthorKey(item);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  if(!order)return groups;
  const keys=new Set([...order,...groups.keys()]);
  return new Map([...keys].filter(key=>groups.has(key)).map(key=>[key,groups.get(key)]));
}

// New rings are ordered by their oldest unseen post. Caught-up authors go
// last, ordered oldest first too. Capture this order when opening playback.
export function glimmerAuthorOrder(reels,viewed){
  return [...glimmerAuthorGroups(reels)].map(([key,posts])=>({
    key,first:posts[0],unseen:posts.find(post=>!viewed.has(post.id))
  })).sort((a,b)=>Number(Boolean(b.unseen))-Number(Boolean(a.unseen))||
    (a.unseen??a.first).created-(b.unseen??b.first).created).map(group=>group.key);
}

export function glimmerSequence(reels,ids,order){
  const included=ids?new Set(ids):null;
  return [...glimmerAuthorGroups(reels,order).values()].flat().filter(item=>!included||included.has(item.id));
}

export function glimmerPlayback(reels,viewed,order=glimmerAuthorOrder(reels,viewed)){
  const active=glimmerSequence(reels,undefined,order);
  const unseen=active.filter(item=>!viewed.has(item.id));
  return unseen.length?unseen:active;
}

// Entering a profile or explicitly swiping to an author changes only that
// author's part of the queue. Preserve the remaining authors for auto-advance.
export function glimmerPlaybackWithAuthor(reels,viewed,item,ids,order=glimmerAuthorOrder(reels,viewed)){
  const key=glimmerAuthorKey(item);
  const groups=glimmerAuthorGroups(reels,order);
  const selected=groups.get(key)??[];
  const chosen=new Set(glimmerPlayback(selected,viewed).map(post=>post.id));
  const included=new Set(ids??glimmerPlayback(reels,viewed,order).map(post=>post.id));
  return [...groups].flatMap(([author,posts])=>posts.filter(post=>(author===key?chosen:included).has(post.id)));
}

export function createCatalog({request=api,hash=()=>location.hash,onChange=()=>{},includeGlimmers=true}={}) {
  const collections=[],curatedCollections=[],streams=[],catalog=[],reels=[],viewed=new Set(),viewing=new Set();
  const defaultArt='assets/acs-icon.png';
  let status='Loading media…',glimmerStatus='Loading Glimmers…',lastCatalog,pending,fullCatalog=false;
  function markSeen(item) {
    if(viewing.has(item.id))return;
    const alreadySeen=viewed.has(item.id);
    viewing.add(item.id);
    viewed.add(item.id);onChange();
    return request('glimmers/'+item.id+'/seen',{method:'POST'}).then(result=>{
      if(result?.notificationsRead)window.dispatchEvent(new Event('acs-announcements-read'));
    }).catch(()=>{if(!alreadySeen){viewed.delete(item.id);onChange();}})
      .finally(()=>viewing.delete(item.id));
  }
  let fullRequested=false;
  async function refreshMedia() {
    const publicCatalog=request(fullCatalog?'media?all=1':'media');
    const communityFeed=includeGlimmers?request('glimmers').catch(error=>({error})):Promise.resolve({error:new Error('Community access required.')});
    let [media,glimmers]=await Promise.all([publicCatalog,communityFeed]);
    const route=hash();
    const missingRecording=route.startsWith('#play/')&&!media.items.some(item=>item.id===route.slice(6));
    const missingSeries=/^#(?:series|collection)\//.test(route)&&!media.items.some(item=>encodeURIComponent(item.collection)===route.split('/')[1]);
    let catalogStatus='';
    if(!fullCatalog&&media.items.length>=1000&&(fullRequested||route==='#media'||route==='#all-media'||route==='#library'||missingRecording||missingSeries)){
      try{
        media=await request('media?all=1');
        fullCatalog=true;
      }catch(error){
        if(!fullRequested&&!['#media','#library'].includes(route))throw error;
        catalogStatus='Only the recent catalog is available. '+error.message;
      }
    }
    const {items,collectionArtwork=[],collectionSort=[],curatedCollections:curated=[]}=media;
    const accessLost=!includeGlimmers||[401,403].includes(glimmers.error?.status);
    const keepFeed=Boolean(glimmers.error&&!accessLost&&reels.length);
    const {reels:posts=keepFeed?reels.filter(item=>item.community):[],seen=[]}=glimmers;
    const nextGlimmerStatus=keepFeed?'':glimmers.error?.message??'';
    const sharedId=canonicalGlimmerRoute(hash()).match(/^#glimmers\/([a-f0-9-]{36})$/)?.[1];
    if (!glimmers.error&&sharedId&&!posts.some(item=>item.id===sharedId)&&!items.some(item=>item.id===sharedId)) {
      const shared=await request('glimmers/'+sharedId).catch(()=>null);
      if (shared) posts.push(shared.reel);
    }
    let viewsChanged=false;
    if(accessLost){
      viewsChanged=viewed.size>0;
      viewed.clear();
    } else if(!glimmers.error) {
      viewsChanged=seen.some(id=>!viewed.has(id));
      seen.forEach(id=>viewed.add(id));
    }
    if(viewsChanged)onChange();
    const activePosts=posts.filter(item=>glimmerIsActive(item));
    const activeCatalog=items.filter(item=>item.reel&&item.video&&!youtubeId(item.video)&&glimmerIsActive(item));
    const fingerprint=JSON.stringify([items,collectionArtwork,collectionSort,curated,activePosts,activeCatalog.map(item=>item.id),nextGlimmerStatus]);
    if (fingerprint===lastCatalog&&status===catalogStatus) return viewsChanged;
    lastCatalog=fingerprint;
    const grouped=new Map();
    const sortModes=new Map(collectionSort.map(entry=>[entry.collection,entry.mode]));
    const artwork=new Map(collectionArtwork.map(c=>[c.collection,c.art]));
    for(const item of items) if(item.collection&&item.collection!=='ACS Media'&&!artwork.has(item.collection)&&item.art) artwork.set(item.collection,item.art);
    catalog.splice(0,catalog.length,...items.map(item=>({...item,art:item.video?(item.art||artwork.get(item.collection)||defaultArt):(artwork.get(item.collection)||defaultArt)})));
    streams.splice(0,streams.length,...catalog);
    for (const item of catalog) {
      if (!item.collection) continue;
      if (!grouped.has(item.collection)) {
        grouped.set(item.collection,{id:encodeURIComponent(item.collection),title:item.collection,art:artwork.get(item.collection)||item.art,items:[]});
      }
      grouped.get(item.collection).items.push(item);
    }
    for(const series of grouped.values()){
      series.items=sortMedia(series.items,sortModes.get(series.title)||'newest');
      series.created=series.items.reduce((latest,item)=>Math.max(latest,item.created),0);
    }
    collections.splice(0,collections.length,...grouped.values());
    const recordings=new Map(catalog.map(item=>[item.id,item]));
    curatedCollections.splice(0,curatedCollections.length,...curated.map(collection=>{
      const entries=collection.entries.flatMap(({kind,value})=>{
        const item=(kind==='series'?grouped:recordings).get(value);
        return item?[{kind,item,id:kind+':'+item.id,title:item.title,created:item.created}]:[];
      });
      const ordered=sortMedia(entries,collection.sortMode==='manual'?'default':collection.sortMode);
      return {id:collection.id,title:collection.title,subtitle:collection.description,entries:ordered,art:collection.art||entries[0]?.item.art||defaultArt,link:'#collections/'+collection.id};
    }).filter(collection=>collection.entries.length));
    reels.splice(0,reels.length,...(glimmers.error&&!keepFeed?[]:[...catalog.filter(item=>item.reel&&item.video&&!youtubeId(item.video)&&glimmerIsActive(item)),...activePosts].sort((a,b)=>a.created-b.created)));
    status=catalogStatus;glimmerStatus=nextGlimmerStatus;
    onChange();
    return true;
  }
  function load({full=false}={}){
    if(full)fullRequested=true;
    pending??=(async()=>{try{return await refreshMedia();}catch(error){const changed=status!==error.message;status=glimmerStatus=error.message;return changed;}})().finally(()=>{pending=null;});
    return pending;
  }
  function pruneExpired(){
    const active=reels.filter(item=>glimmerIsActive(item));
    if(active.length===reels.length)return false;
    for(const item of reels)if(!glimmerIsActive(item))viewed.delete(item.id);
    reels.splice(0,reels.length,...active);onChange();return true;
  }
  function mediaFor(page,part){
    if(page==='play')return streams.find(i=>i.id===part||i.aliases?.includes(part));
    if(page==='glimmers')return part?reels.find(item=>item.id===part&&glimmerIsActive(item)):glimmerPlayback(reels,viewed)[0];
  }
  return {collections,curatedCollections,streams,catalog,reels,viewed,load,markSeen,mediaFor,pruneExpired,get status(){return status;},get glimmerStatus(){return glimmerStatus;}};
}
export function updateGlimmerLinks(links,{reels,viewed}){
  const hasNew=reels.some(r=>!viewed.has(r.id));
  links.forEach(link=>{
    link.dataset.hasNewReels=String(hasNew);
    link.dataset.hasReels=String(reels.length>0);
    link.setAttribute('aria-label',hasNew?'ACS Glimmers · new glimmers available':'ACS Glimmers');
  });
}
