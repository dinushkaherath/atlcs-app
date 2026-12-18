const all={label:'Everyone in this chat',token:'@all',all:true};
const fold=value=>value.toLowerCase();
const word=/[\p{L}\p{N}\p{M}_@]/u;
const escapeRegex=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

export function mentionChoices(people){
  const names=people.map(({id,name})=>({id,label:name.replace(/[@\s]+/gu,' ').trim()||'ACS member'}));
  const counts=new Map();
  for(const {label} of names)counts.set(fold(label),(counts.get(fold(label))??0)+1);
  const taken=new Set(['@all',...names.map(({label})=>'@'+fold(label))]);
  return [all,...names.map(({id,label})=>{
    if(fold(label)!=='all'&&counts.get(fold(label))===1)return {id,label,token:'@'+label};
    let length=6, token;
    do {
      token='@'+label+' ('+id.slice(0,length)+')';
      length++;
    }while(taken.has(fold(token))&&length<=id.length+1);
    taken.add(fold(token));
    return {id,label:token.slice(1),token};
  })];
}

export function matchMentions(body,people){
  if(!body.includes('@'))return [];
  const choices=mentionChoices(people);
  const tokens=new Map(choices.map(choice=>[fold(choice.token),choice]));
  const pattern=new RegExp('(?<![\\p{L}\\p{N}\\p{M}_@])(?:'+
    choices.map(({token})=>token).sort((a,b)=>b.length-a.length).map(escapeRegex).join('|')+
    ')(?![\\p{L}\\p{N}\\p{M}_@-])','giu');
  return [...body.matchAll(pattern)].flatMap(match=>{
    const choice=tokens.get(fold(match[0]));
    return choice?[{start:match.index,end:match.index+match[0].length,...choice}]:[];
  });
}

export function mentionQuery(body,caret){
  const start=body.lastIndexOf('@',caret-1);
  if(caret<1||start<0||word.test(body[start-1]??''))return null;
  const query=body.slice(start+1,caret);
  if(query.length>70||/[^\p{L}\p{N}\p{M} ._'’()\-]/u.test(query))return null;
  return {start,end:caret,query:fold(query)};
}

const emojiSegmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const emojiPart=/(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3)/u;
const emojiCharacters=/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\u200D|\uFE0F)+$/u;
export function isCustomEmoji(value){
  if(typeof value!=='string'||!value||value.length>40||!emojiPart.test(value)||!emojiCharacters.test(value))return false;
  const segments=emojiSegmenter.segment(value)[Symbol.iterator]();
  segments.next();
  return segments.next().done;
}

// Hashtags are standalone words, not URL fragments or app routes.
export function hashtagRanges(text){
  return [...text.matchAll(/(?<![^\s(\[{"'“‘])#[\p{L}\p{N}\p{M}_]+(?![\p{L}\p{N}\p{M}_/])/gu)]
    .map(match=>({start:match.index,end:match.index+match[0].length,hashtag:true}));
}
