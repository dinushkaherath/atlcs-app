// The photo viewer and PDF reader load when a recording page needs them.
const bindPhotoPreviews=(...args)=>void import('./photo-viewer.js').then(module=>module.bindPhotoPreviews(...args));
const bindChatPdfViewer=(...args)=>void import('./pdf-reader.js').then(module=>module.bindChatPdfViewer(...args));
import {bindSearchEnter,get,put,esc,time,heading,searchField,bindSearchClear,linkButton,row,empty,recordingDateLabel,adminEditLink,youtubeMark,shareLinkButton,icon,iconButton,showDialog} from '../ui.js';
import {stack,section,block,collectionLink} from './components.js';
import {mediaSortOptions,sortMedia} from './media-order.js';
import {api,readNotificationsAt} from '../api.js';
import {wireCollectionDownload,wireDownload} from '../offline-media.js';
import {youtubeFormat,youtubeId} from '../youtube.js';

const formatLabels={series:'Series',other:'Other recordings',video:'YouTube videos',short:'YouTube Shorts'};
function mediaGroups(items){
  const groups={series:[],other:[],video:[],short:[]};
  for(const entry of items){
    const format=entry.kind==='series'?'series':youtubeFormat((entry.item??entry).video);
    groups[format??'other'].push(entry);
  }
  if(!groups.video.length&&!groups.short.length)return [['all',items]];
  return Object.entries(groups).filter(([,group])=>group.length);
}
function visibleGroups(groups,showShorts){
  if(groups.length<2||!groups.some(([format])=>format==='short'))return groups;
  return groups.filter(([format])=>(format==='short')===showShorts);
}
function groupedRows(groups,renderItem){
  return groups.map(([format,group])=>{
    const rows=group.map(renderItem).join('');
    return format==='all'?rows:'<section>'+section(formatLabels[format])+stack(rows)+'</section>';
  }).join('');
}

export function createMediaViews(store,player){
  const {catalog,collections,curatedCollections=[],streams}=store;
  const sessionSort=new Map();
  const sortMode=key=>sessionSort.get(key)??get('media-sort',{})[key]??'default';
  const sorted=(items,key)=>sortMedia(items,sortMode(key));
  function episodeRow(item) {
    return recordingRow(item,player.history()[item.id]);
  }
  function recordingRow(item,record) {
    return row({title:item.title,copy:[recordingDateLabel(item.recordedOn),record?player.label(record):item.subtitle].filter(Boolean).join(' · '),href:'#play/'+item.id,
      art:item.art,glyph:item.video?'video':'headphones',end:item.duration?time(item.duration):null,youtube:Boolean(youtubeId(item.video)),
      progress:record?.duration?record.position/record.duration*100:0,
      action:!item.community&&adminEditLink('media','recordings/'+item.id,'Edit recording · '+item.title)});
  }
  function historyRows(records) {
    return stack(records.map(([id])=>episodeRow(streams.find(i=>i.id===id))).join(''));
  }
  function homePlayback() {
    const saved=player.ordered().filter(([,r])=>!r.complete&&r.position>0).slice(0,3);
    const featureItem=catalog[0];
    return saved.length?historyRows(saved):featureItem?stack(episodeRow(featureItem)):'<p class="muted">'+esc(store.status||'New recordings will appear here.')+'</p>';
  }
  function mediaPlayback() {
    const saved=player.ordered().filter(([,r])=>!r.complete&&r.position>0).slice(0,4);
    const resume=saved.length?block(section('Continue where you left off')+historyRows(saved)):'';
    const recent=catalog.slice(0,5);
    const newlyAdded=recent.length?block(section('Newly added')+stack(recent.map(episodeRow).join(''))):'';
    return resume+newlyAdded;
  }
  function mediaCollections() {
    const cards=items=>'<div class="media-collection-grid">'+items.map(c=>{
      const isCollection=Array.isArray(c.entries),count=isCollection?c.entries.length:c.items?.length??0;
      return '<a class="media-collection-card" href="'+esc(collectionLink(c))+'"><img src="'+esc(c.art)+'" loading="lazy" alt=""><span class="media-collection-copy"><strong>'+esc(c.title)+'</strong>'+
        (c.subtitle?'<span class="muted">'+esc(c.subtitle)+'</span>':'')+
        '<span class="media-collection-count">'+count+' '+(isCollection?'items':count===1?'recording':'recordings')+'</span></span></a>';
    }).join('')+'</div>';
    const groups=(curatedCollections.length?block(section('Collections')+cards(curatedCollections)):'')+
      (collections.length?block(section('Series')+cards(collections)):'');
    return groups||empty(store.status||'There are no recordings yet.');
  }
  function mediaFavorites(){const saved=catalog.filter(i=>get('media-favorites',[]).includes(i.id));return saved.length?block(section('Favorites')+stack(saved.map(episodeRow).join(''))):'';}
  let searchQuery='',visibleResults=30,searchIndex;
  const normalizeSearch=value=>String(value??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/['’]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  function indexMedia(items,kind){
    return items.map(item=>{
      const title=normalizeSearch(item.title);
      const details=normalizeSearch([item.subtitle,item.collection,item.recordedOn,recordingDateLabel(item.recordedOn)].filter(Boolean).join(' '));
      return {item,kind,title,text:title+' '+details};
    });
  }
  function updateMediaSearch(view,{refresh=false}={}){
    if(refresh)searchIndex=null;
    const status=view.querySelector('[data-media-search-status]');
    if(!status)return;
    const results=view.querySelector('[data-media-results]');
    const more=view.querySelector('[data-more-media]');
    const active=Boolean(searchQuery.trim());
    view.querySelector('[data-media-browse]').hidden=active;
    view.querySelector('[data-media-matches]').hidden=!active;
    if(!active){results.replaceChildren();status.textContent='';return;}
    searchIndex??=[...indexMedia(curatedCollections,'Collection'),...indexMedia(collections,'Series'),...indexMedia(catalog,'Recording')];
    const query=normalizeSearch(searchQuery),terms=query.split(' ');
    const matches=query?searchIndex.filter(entry=>terms.every(term=>entry.text.includes(term))).map(entry=>{
      const rank=entry.title===query?0:entry.title.startsWith(query)?1:entry.title.includes(query)?2:terms.every(term=>entry.title.includes(term))?3:4;
      return {entry,rank};
    }).sort((a,b)=>a.rank-b.rank):[];
    const history=player.history();
    results.innerHTML=matches.slice(0,visibleResults).map(({entry:{item,kind}})=>kind==='Recording'?
      recordingRow(item,history[item.id]):row({title:item.title,copy:[kind,item.subtitle].filter(Boolean).join(' · '),href:collectionLink(item),art:item.art,glyph:'folder'})).join('');
    status.textContent=matches.length?matches.length+(matches.length===1?' result':' results'):
      store.status||'No matches. Try another title, series, or keyword.';
    more.hidden=matches.length<=visibleResults;
  }
  function renderMedia(view){
    view.innerHTML=media();
    const input=view.querySelector('#media-search');
    input.value=searchQuery;
    bindSearchClear(input,view.querySelector('[data-search-clear]'),()=>{
      searchQuery=input.value;
      visibleResults=30;
      updateMediaSearch(view);
    });
    bindSearchEnter(input,()=>view.querySelector('[data-media-results] a.list-row'));
    view.querySelector('[data-more-media]').onclick=()=>{
      const previous=visibleResults;
      visibleResults+=30;
      updateMediaSearch(view);
      view.querySelector('[data-media-results]').querySelectorAll('a.list-row')[previous]?.focus();
    };
    updateMediaSearch(view,{refresh:true});
  }
  function media() {
    return '<div class="media-page-head">'+heading('Media','Messages, series, and recordings from ACS.')+
      '<nav class="media-shortcuts" aria-label="Media shortcuts">'+linkButton('All media','#all-media','outline','headphones')+linkButton('Downloads','#downloads','outline','folder')+linkButton('Play history','#history','outline','history')+'</nav></div>'+
      '<div role="search" aria-label="Media">'+searchField('media-search','Search media',{placeholder:'Search recordings, series, and collections'})+'</div>'+
      '<div data-media-matches hidden><p class="muted" role="status" data-media-search-status></p><div class="stack" data-media-results></div><button type="button" class="button outline" data-more-media hidden>Show more results</button></div>'+
      '<div data-media-browse><div data-media-playback>'+mediaPlayback()+'</div>'+
      '<div data-media-favorites>'+mediaFavorites()+'</div><div data-media-collections>'+mediaCollections()+'</div></div>';
  }
  const sortControl=label=>'<div class="media-list-controls"><label class="field media-sort"><span>Sort by</span><select data-series-sort>'+
    (label?[['default',label],...mediaSortOptions]:mediaSortOptions).map(([value,title])=>'<option value="'+value+'">'+title+'</option>').join('')+'</select></label>'+
    '<button type="button" class="button outline" data-switch-format hidden>Show Shorts</button></div>';
  const cover=art=>'<button class="photo-preview detail-artwork" type="button" data-view-photo aria-label="View cover image" aria-haspopup="dialog"><img src="'+esc(art)+'" alt=""></button>';
  const backToMedia=()=>linkButton('Back to media','#media','outline','back');
  const visibleRecordings=new Map();
  const shortsViews=new Set();
  function displayGroups(view,items,key){
    const groups=mediaGroups(items);
    const showShorts=shortsViews.has(key);
    const visible=visibleGroups(groups,showShorts);
    const button=view.querySelector('[data-switch-format]');
    button.hidden=visible.length===groups.length;
    button.textContent=showShorts?'Show videos':'Show Shorts';
    return visible;
  }
  function bindFormatSwitch(view,key,render){
    view.querySelector('[data-switch-format]').onclick=()=>{
      if(shortsViews.has(key))shortsViews.delete(key);
      else shortsViews.add(key);
      render();
    };
  }
  function updateAllMedia(view){
    const mode=view.querySelector('[data-series-sort]').value;
    const history=player.history();
    let shown=0;
    const target=view.querySelector('[data-episodes]');
    const groups=displayGroups(view,sortMedia(catalog,mode),'all-media');
    const total=groups.reduce((count,[,group])=>count+group.length,0);
    target.innerHTML=groups.map(([format,group])=>{
      const recordings=group.slice(0,visibleRecordings.get(format)??30);
      shown+=recordings.length;
      const more=recordings.length<group.length?'<button class="button outline" data-more-media="'+format+'">Show more '+(formatLabels[format]??'recordings')+'</button>':'';
      return '<section data-format="'+format+'">'+(format==='all'?'':section(formatLabels[format]))+
        stack(recordings.map(item=>recordingRow(item,history[item.id])).join(''))+more+'</section>';
    }).join('');
    view.querySelector('[role="status"]').textContent=store.status||(catalog.length?
      shown+' of '+total+' recordings':'There are no recordings yet.');
  }
  function renderAllMedia(view){
    view.innerHTML='<div class="back">'+backToMedia()+'</div><div class="section-head media-items-heading">'+heading('All media')+sortControl()+
      '</div><p class="muted" role="status"></p><div class="stack" data-episodes></div>';
    const select=view.querySelector('[data-series-sort]');
    const saved=sortMode('all-media');
    select.value=mediaSortOptions.some(([mode])=>mode===saved)?saved:'newest';
    select.onchange=()=>{
      sessionSort.set('all-media',select.value);
      put('media-sort',{...get('media-sort',{}),'all-media':select.value});
      visibleRecordings.clear();
      updateAllMedia(view);
    };
    const target=view.querySelector('[data-episodes]');
    bindFormatSwitch(view,'all-media',()=>updateAllMedia(view));
    target.onclick=event=>{
      const button=event.target.closest('button[data-more-media]');
      if(!button)return;
      const format=button.dataset.moreMedia;
      const previous=visibleRecordings.get(format)??30;
      visibleRecordings.set(format,previous+30);
      updateAllMedia(view);
      target.querySelector('[data-format="'+format+'"]').querySelectorAll('a.list-row')[previous]?.focus();
    };
    updateAllMedia(view);
  }
  function parentLinks(series,recording){
    const parents=curatedCollections.filter(parent=>parent.entries.some(entry=>
      entry.kind==='series'?entry.item.id===series?.id:entry.item.id===recording?.id));
    const destinations=parents.map(parent=>({parent,kind:'Collection'}));
    if(recording&&series)destinations.unshift({parent:series,kind:'Series'});
    if(!destinations.length)return backToMedia();
    if(destinations.length===1){
      const [{parent,kind}]=destinations;
      return linkButton('Back to '+kind.toLowerCase(),collectionLink(parent),'outline','back');
    }
    return '<button type="button" class="button outline" data-open-media-parents aria-haspopup="dialog">'+icon('back')+'Back to…</button>'+
      '<dialog class="action-dialog" data-media-parents aria-label="Back to"><div class="section-head"><h2>Back to</h2>'+
      '<form method="dialog">'+iconButton('x','Close',{type:'submit'})+'</form></div>'+
      '<nav class="stack" aria-label="Media destinations">'+destinations.map(({parent,kind})=>
        row({title:parent.title,copy:kind,href:collectionLink(parent),glyph:'folder'})).join('')+'</nav></dialog>';
  }
  function bindParentLinks(view){
    const button=view.querySelector('[data-open-media-parents]');
    if(!button)return;
    const dialog=view.querySelector('[data-media-parents]');
    button.onclick=()=>showDialog(dialog);
    dialog.onclick=event=>{
      if(event.target.closest('a'))dialog.close();
    };
  }
  const autoplayButton='<button type="button" class="button primary" data-autoplay>Autoplay all</button>';
  const mediaItems=(title,order,rows='')=>block(section(title,autoplayButton)+sortControl(order)+
    '<div class="stack" data-episodes>'+rows+'</div>');
  function bindAutoplay(view,item,entries,key){
    const button=view.querySelector('[data-autoplay]');
    const recordings=()=>sorted(entries,key).flatMap(entry=>entry.kind==='series'?entry.item.items:[entry.item??entry]);
    button.disabled=!recordings().some(recording=>recording.audio||recording.video);
    button.onclick=()=>player.startQueue(item.title,recordings());
  }
  function collection(c) {
    const key='series:'+c.id;
    const groups=visibleGroups(mediaGroups(sorted(c.items,key)),shortsViews.has(key));
    const manage=adminEditLink('media','series/'+c.id,'Edit series');
    return '<div class="back form-actions">'+parentLinks(c)+manage+shareLinkButton('#series/'+c.id,c.title,{label:'Share series link'})+'</div><section class="detail-banner">'+cover(c.art)+heading(c.title,c.subtitle,'Media series')+'</section>'+
      '<div data-collection-download></div>'+mediaItems('In this series','Series order',groupedRows(groups,episodeRow));
  }
  function renderSorted(view,items,key,renderItem) {
    const select=view.querySelector('[data-series-sort]');
    select.value=sortMode(key);
    const target=view.querySelector('[data-episodes]');
    const render=()=>{
      const markup=groupedRows(displayGroups(view,sorted(items,key),key),renderItem);
      if(target.innerHTML!==markup)target.innerHTML=markup;
    };
    bindFormatSwitch(view,key,render);
    select.addEventListener('change',()=>{
      sessionSort.set(key,select.value);
      put('media-sort',{...get('media-sort',{}),[key]:select.value});
      render();
    });
    render();
  }
  function renderCollection(view,item){
    view.innerHTML=item?collection(item):empty(store.status||'This series could not be found.',linkButton('Browse media','#media'));
    if(item){
      bindParentLinks(view);
      bindPhotoPreviews(view.querySelector('.detail-banner'),view);
      renderSorted(view,item.items,'series:'+item.id,episodeRow);
      bindAutoplay(view,item,item.items,'series:'+item.id);
      wireCollectionDownload(view.querySelector('[data-collection-download]'),item.items,view);
    }
  }
  const collectionEntry=entry=>entry.kind==='series'?row({title:entry.title,copy:'Series · '+entry.item.items.length+' recordings',href:collectionLink(entry.item),art:entry.item.art,glyph:'folder'}):episodeRow(entry.item);
  function renderCuratedCollection(view,item){
    const manage=item&&adminEditLink('media','collections/'+item.id,'Edit collection');
    view.innerHTML=item?'<div class="back form-actions">'+backToMedia()+manage+shareLinkButton('#collections/'+item.id,item.title,{label:'Share collection link'})+'</div><section class="detail-banner">'+cover(item.art)+heading(item.title,item.subtitle,'Media collection')+'</section>'+
      mediaItems('In this collection','Collection order'):
      empty(store.status||'This collection could not be found.',linkButton('Browse media','#media'));
    if(item){
      bindPhotoPreviews(view.querySelector('.detail-banner'),view);
      renderSorted(view,item.entries,'collection:'+item.id,collectionEntry);
      bindAutoplay(view,item,item.entries,'collection:'+item.id);
    }
  }
  function updateSeriesRows(view,page,part){
    const item=(page==='collections'?curatedCollections:collections).find(item=>item.id===part);
    const target=view.querySelector('[data-episodes]');
    if(!item||!target)return;
    const curated=page==='collections';
    const key=(curated?'collection:':'series:')+item.id;
    const items=sorted(curated?item.entries:item.items,key);
    const markup=groupedRows(displayGroups(view,items,key),curated?collectionEntry:episodeRow);
    if(target.innerHTML!==markup)target.innerHTML=markup;
  }
  function historyList() {
    const records=player.ordered();
    return records.length?historyRows(records):empty('Your videos and audio will appear here after you play them.',linkButton('Browse media','#media','primary','play'));
  }
  function history() {
    return heading('Play History','Saved on this browser. Open any item to pick up where you left off.')+
      '<div data-history-list>'+historyList()+'</div>';
  }
  function updateContinue(view) {
    const slot=view.querySelector('[data-profile-continue]');
    if (!slot) return;
    const saved=player.ordered().filter(([,r])=>!r.complete&&r.position>0);
    slot.innerHTML=saved.length?'<div class="continue-cards">'+saved.map(([id,r])=>{
      const item=streams.find(i=>i.id===id);
      const remaining=Math.max(0,Math.ceil(r.duration-r.position));
      return '<a class="collection" href="#play/'+id+'"><div class="continue-image"><img src="'+esc(item.art)+'" alt="" loading="lazy" decoding="async"><span>'+time(r.duration)+'</span></div><div class="feature-copy"><h3>'+esc(item.title)+(youtubeId(item.video)?youtubeMark:'')+'</h3><p class="muted">'+(remaining<60?remaining+' sec left':Math.ceil(remaining/60)+' min left')+' · '+time(r.position)+' saved</p></div></a>';
    }).join('')+'</div>':empty('Start a video or audio recording and it will appear here.',linkButton('Explore media','#media','primary','play'));
  }
  function renderPlay(view,after,item) {
    if (!item) {
      view.innerHTML=empty(store.status||'This media item could not be found.',linkButton('Browse media','#media'));
      return;
    }
    const series=collections.find(series=>series.title===item.collection);
    const back=item.community?linkButton('Back to glimmer','#glimmers/'+item.id,'outline','back'):parentLinks(series,item);
    if(!item.community)readNotificationsAt('#play/'+item.id);
    const detail=item.community?item.author:[item.collection,recordingDateLabel(item.recordedOn)].filter(Boolean).join(' · ');
    const youtube=Boolean(youtubeId(item.video));
    view.innerHTML='<header class="recording-heading"><div class="back form-actions">'+back+
      (item.community?'':adminEditLink('media','recordings/'+item.id,'Edit recording'))+
      shareLinkButton('#'+(item.community?'glimmers':'play')+'/'+item.id,item.title,{label:'Share recording link'})+'</div>'+
      heading(item.title,item.community?item.caption:item.subtitle,detail,{youtube})+
      (item.alternateReplay&&youtubeId(item.alternateReplay)?'<p><a class="button outline" target="_blank" rel="noopener noreferrer" href="'+esc(item.alternateReplay)+'">Alternate YouTube replay</a></p>':'')+'</header>';
    bindParentLinks(view);
    if(!item.community&&view.prepend){
      const side=document.createElement('aside');
      side.className='panel ux-media-side';
      side.setAttribute('aria-label','Browse recordings');
      side.innerHTML='<h2>Browse recordings</h2><label class="field">Search library<input type="search" placeholder="Title or series" data-side-media-search></label><div class="stack" data-side-media-list></div>';
      view.prepend(side);
      const input=side.querySelector('input'),list=side.querySelector('[data-side-media-list]');
      function render(){
        const query=input.value.trim().toLowerCase();
        const matches=(query?catalog.filter(i=>(i.title+' '+i.collection).toLowerCase().includes(query)):series?.items?.length?series.items:catalog).slice(0,30);
        list.innerHTML=matches.map(i=>row({title:i.title,copy:i.collection,href:'#play/'+i.id,glyph:'headphones'})).join('')||'<p class="muted">No matching recordings.</p>';
        for(const link of list.querySelectorAll('a'))if(link.getAttribute('href')==='#play/'+item.id)link.setAttribute('aria-current','page');
      }
      input.oninput=render;render();
    }
    after.innerHTML=player.controls(item);
    if (item.community) return;
    if(youtube){
      after.insertAdjacentHTML('beforeend','<div class="type-actions"><a class="button text-button" target="_blank" rel="noopener" href="'+
        esc(item.video)+'">Open on YouTube</a></div>');
    }
    wireDownload(after,item,view);
    const documents=document.createElement('section');
    documents.className='panel';
    documents.hidden=true;
    after.append(documents);
    api('media-documents/'+item.id).then(({items})=>{
      if(!documents.isConnected||!items.length)return;
      documents.innerHTML='<h2>Documents</h2><div class="stack">'+items.map(doc=>{
        const url='/api/media-documents/'+esc(item.id)+'/'+esc(doc.id);
        return '<div class="form-actions"><a class="button outline" href="'+url+'" data-media-pdf="'+esc(doc.id)+'" data-pdf-title="'+esc(doc.name)+'">'+esc(doc.name)+'</a>'+
          '<a class="button text-button" href="'+url+'" download="'+esc(doc.name)+'">Download PDF</a></div>';
      }).join('')+'</div>';
      documents.hidden=false;
      bindChatPdfViewer(documents,view,{backLabel:'Back to recording',selector:'[data-media-pdf]',keyPrefix:'media'});
    }).catch(()=>{});
    const transcript=document.createElement('details');
    transcript.className='panel recording-transcript';
    transcript.innerHTML='<summary>Transcript</summary><p class="muted" role="status">Loading…</p>';
    after.append(transcript);
    const content=transcript.querySelector('p');
    let transcriptRequested=false;
    transcript.ontoggle=()=>{
      if(!transcript.open||transcriptRequested)return;
      transcriptRequested=true;
      content.textContent='Loading…';
      api('transcripts/'+item.id).then(({body})=>{
        if(transcript.isConnected)content.textContent=body||'No transcript has been published.';
      }).catch(()=>{
        if(transcript.isConnected)content.textContent='Transcript unavailable. Reopen to retry.';
        transcriptRequested=false;
      });
    };
    if(!series)return;
    const episodes=mediaGroups(sorted(series.items,'series:'+series.id)).flatMap(([,group])=>group);
    const index=episodes.findIndex(recording=>recording.id===item.id);
    const next=index>=0?episodes[index+1]:null;
    if (next) after.insertAdjacentHTML('beforeend',block(section('Next in this series')+episodeRow(next)));
  }
  return {episodeRow,homePlayback,mediaPlayback,mediaCollections,mediaFavorites,media,renderMedia,renderAllMedia,updateAllMedia,updateMediaSearch,collection,renderCollection,renderCuratedCollection,updateSeriesRows,historyList,history,updateContinue,renderPlay};
}
