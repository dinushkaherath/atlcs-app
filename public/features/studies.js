import {api} from '../api.js';
import {heading,esc,row,empty,linkButton} from '../ui.js';
const route=id=>'#studies/'+encodeURIComponent(id);
const label=r=>[r.label,r.section,r.date].filter(Boolean).join(' · ');
const detail=r=>row({title:r.title,href:route(r.id),copy:label(r),glyph:r.play?'headphones':'book'});
let query='',section='';
function prose(text,ids){
  const safe=esc(text.replace(/<img[^>]*>/gi,'').replace(/<\/?(?:u|b|i|strong|p)>/gi,'').replace(/<br\s*\/?>/gi,'\n'));
  return safe.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g,(_,name,url)=>{
    const id=/notes\.subsplash\.com\/fill-in\/view\?page=([\w-]+)/.exec(url)?.[1];
    return id&&ids.has(id)?'<a href="'+route(id)+'">'+name+'</a>':name;
  }).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/^#{1,5} (.+)$/gm,'<strong>$1</strong>');
}
export async function studies(view,id){
  const token=document.createElement('div');
  token.textContent='Loading study library…';
  view.replaceChildren(token);
  try{
    const [{items},page]=await Promise.all([api('studies'),id?api('studies?id='+encodeURIComponent(id)):null]);
    if(!view.contains(token))return;
    const byId=new Map(items.map(r=>[r.id,r]));
    if(page){
      const actions=[page.play&&linkButton('Play recording','#play/'+page.play,'primary'),page.pdf&&linkButton('Read PDF',page.pdf,'outline'),...page.links.map(u=>'<a class="button outline" rel="noreferrer noopener" target="_blank" href="'+esc(u)+'">Watch on '+esc(new URL(u).hostname)+'</a>')].filter(Boolean);
      view.innerHTML=linkButton('Study library','#studies','outline')+heading(page.title)+'<p class="muted">'+esc(label(page))+'</p><div class="stack">'+actions.join('')+'</div><article style="white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.75;margin:1.5rem auto;max-width:65ch">'+prose(page.body,byId)+'</article>'+(page.related||[]).map(k=>byId.get(k)).filter(Boolean).map(detail).join('');
      return;
    }
    const groups=r=>[r.section,...(r.groups||[]).map(g=>g.name)];
    const options=[...new Set(items.flatMap(groups))].sort();
    view.innerHTML=heading('Study library')+'<div class="field"><label for="study-query">Search by title, lesson or series</label><input type="search" id="study-query"></div><div class="field"><label for="study-group">Collection</label><select id="study-group"><option value="">All collections</option>'+options.map(g=>'<option>'+esc(g)+'</option>').join('')+'</select></div><p role="status" class="muted"></p><div class="stack" data-results></div>';
    const input=view.querySelector('input'),select=view.querySelector('select'),results=view.querySelector('[data-results]');
    input.value=query;select.value=section;
    function render(){
      section=select.value;query=input.value;
      const matches=items.filter(r=>(!section||groups(r).includes(section))&&[r.title,label(r),...groups(r)].join(' ').toLowerCase().includes(query.toLowerCase().trim()));
      const rank=r=>r.groups?.find(g=>g.name===section)?.position??1e6;
      if(section)matches.sort((a,b)=>rank(a)-rank(b));
      view.querySelector('[role=status]').textContent=matches.length+' results';
      let count=0;
      function more(){
        count+=40;
        results.innerHTML=matches.slice(0,count).map(detail).join('')||(empty('No matching studies.'));
        if(matches.length>count){
          const button=document.createElement('button');button.className='button outline';button.textContent='Show more';button.onclick=more;results.append(button);
        }
      }
      more();
    }
    input.oninput=select.onchange=render;render();
  }catch(e){if(view.contains(token))view.innerHTML=empty('Study library unavailable. Please reconnect and try again.');}
}
