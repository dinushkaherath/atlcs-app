import {plainTextLinks} from '../item-links.js';
import {esc} from '../ui.js';
export const stack=html=>'<div class="stack">'+html+'</div>';
export const section=(title,action='')=>'<div class="section-head"><h2>'+esc(title)+'</h2>'+action+'</div>';
export const block=body=>'<section class="block">'+body+'</section>';
export const collectionLink=c=>c.link??'#series/'+c.id;
export function collectionCard(c) {
  return '<a class="collection" href="'+esc(collectionLink(c))+'"><img src="'+esc(c.art)+'" loading="lazy" alt=""><div class="feature-copy"><h3>'+esc(c.title)+'</h3>'+(c.subtitle?'<p class="muted">'+esc(c.subtitle)+'</p>':'')+'</div></a>';
}

export function eventText(value) {
  const text=String(value??'');
  let markup='',offset=0;
  for(const {start,end,href} of plainTextLinks(text)){
    markup+=esc(text.slice(offset,start))+'<a href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">'+esc(text.slice(start,end))+'</a>';
    offset=end;
  }
  return markup+esc(text.slice(offset));
}
