// Map the normalized search text back to its original UTF-16 offsets. Song
// searches ignore punctuation and apostrophes, including across lyric lines.
function normalizedText(text){
  let value='', offsets=[];
  for(const match of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)){
    const original=match[0], start=match.index, end=start+original.length;
    for(const char of original.normalize('NFKC').toLowerCase()){
      if(/['‘’]/u.test(char))continue;
      const word=/[\p{L}\p{M}\p{N}]/u.test(char);
      if(!word&&(!value||value.endsWith(' ')))continue;
      const segment=word?char:' ';
      value+=segment;
      for(let i=0;i<segment.length;i++)offsets.push({start,end});
    }
  }
  return {value:value.trimEnd(),offsets};
}
export function phraseRanges(text,query,{wholeWords=false}={}){
  if(!query)return [];
  const {value,offsets}=normalizedText(text);
  const phrase=normalizedText(query).value;
  if(!phrase)return [];
  const ranges=[];
  for(let start=value.indexOf(phrase);start>=0;start=value.indexOf(phrase,start+phrase.length)){
    const end=start+phrase.length;
    if(wholeWords&&(start>0&&value[start-1]!==' '||end<value.length&&value[end]!==' '))continue;
    const range=[offsets[start].start,offsets[end-1].end];
    if(ranges.at(-1)?.[1]>range[0])continue;
    ranges.push(range);
  }
  return ranges;
}

// Use text nodes rather than replacing rendered HTML: chord anchors, controls
// and verse numbers retain their original structure and event handlers.
export function clearSearchMarks(root){
  for(const mark of root.querySelectorAll('mark.search-phrase')){
    const parent=mark.parentNode;
    mark.replaceWith(...mark.childNodes);
    parent.normalize();
  }
}
export function markSearchPhrase(roots,query,{wholeWords=false,skipSelector,findRanges=phraseRanges}={}){
  if(!query)return 0;
  const pieces=[];
  let text='';
  for(const root of roots){
    if(!root)continue;
    if(text)text+=' ';
    const walker=root.ownerDocument.createTreeWalker(root,4);
    for(let node; (node=walker.nextNode());){
      if(skipSelector&&node.parentElement.closest(skipSelector))continue;
      const start=text.length;
      text+=node.data;
      pieces.push({node,start,end:text.length});
    }
  }
  const ranges=findRanges(text,query,{wholeWords});
  let index=0;
  for(const {node,start,end} of pieces){
    while(index<ranges.length&&ranges[index][1]<=start)index++;
    if(index===ranges.length||ranges[index][0]>=end)continue;
    const fragment=node.ownerDocument.createDocumentFragment();
    let from=0;
    for(let i=index;i<ranges.length&&ranges[i][0]<end;i++){
      const a=Math.max(0,ranges[i][0]-start),b=Math.min(end,ranges[i][1])-start;
      if(a>from)fragment.append(node.data.slice(from,a));
      const mark=node.ownerDocument.createElement('mark');
      mark.className='search-phrase';
      mark.textContent=node.data.slice(a,b);
      fragment.append(mark);
      from=b;
    }
    if(from<node.length)fragment.append(node.data.slice(from));
    node.replaceWith(fragment);
  }
  return ranges.length;
}

// A search result owns these marks until the reader next interacts with it.
// Programmatic scrolling and focus changes leave them visible.
export function transientSearchMarks(root,onFade){
  let interaction,timer;
  function clear(){
    interaction?.abort();
    interaction=undefined;
    clearTimeout(timer);
    timer=undefined;
    if(root.querySelector('mark.search-phrase'))clearSearchMarks(root);
  }
  function fade(){
    onFade?.();
    if(matchMedia('(prefers-reduced-motion: reduce)').matches){clear();return;}
    interaction.abort();
    interaction=undefined;
    for(const mark of root.querySelectorAll('mark.search-phrase'))mark.classList.add('search-phrase-fading');
    timer=setTimeout(clear,1200);
  }
  function arm(){
    if(interaction)return;
    interaction=new AbortController();
    for(const type of ['pointerdown','touchstart','wheel','keydown','click']){
      document.addEventListener(type,fade,{capture:true,passive:true,signal:interaction.signal});
    }
  }
  return {arm,clear};
}

// Do not apply an old search again when a reader returns with Back or reloads.
export function consumeSearchPhrase(phrase){
  if(!phrase||history.state?.searchPhrase!==phrase)return;
  const state={...history.state};
  delete state.searchPhrase;
  history.replaceState(Object.keys(state).length?state:null,'');
}
