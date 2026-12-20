// Tabs in a Library document, kept inside its one Markdown text so live editing, history and search keep working.
// Each tab after the first starts with a marker line; the first tab has one only once it is named.
//   <!-- acs-tab id="k3x9q2" title="Schedule" -->
// The marker sits between blocks (a blank line before and after), and Markdown readers elsewhere show nothing for it.
export const maxTabs=50,maxTitle=100;
const marker=/(^|\n\n)<!-- acs-tab id="([A-Za-z0-9_-]{1,16})" title="([^"\n]{0,600})" -->(?=\n\n|$)/g;
const decode=value=>value.replace(/&(quot|lt|gt|amp);/g,(_,name)=>({quot:'"',lt:'<',gt:'>',amp:'&'})[name]);
const encode=value=>value.replace(/[&"<>]/g,c=>({'&':'&amp;','"':'&quot;','<':'&lt;','>':'&gt;'})[c]);
export const cleanTitle=value=>String(value??'').replace(/\s+/g,' ').trim().slice(0,maxTitle);
export const newTabId=()=>Math.random().toString(36).slice(2,8)||'t';
export const tabLine=(id,title)=>'<!-- acs-tab id="'+id+'" title="'+encode(cleanTitle(title))+'" -->';

// The tabs in order: {id, title, start, end}, where start..end is the tab's own text.
// The unnamed first tab has id '' and title null.
export function readTabs(text){
  const found=[...String(text).matchAll(marker)].map(match=>({at:match.index+match[1].length,id:match[2],title:decode(match[3]),after:match.index+match[0].length}));
  const tabs=[];
  if(!found.length||found[0].at>0)tabs.push({id:'',title:null,start:0,end:found.length?found[0].at-(found[0].at>=2?2:0):text.length});
  found.forEach((tab,i)=>{
    const next=found[i+1],end=next?next.at-2:text.length;
    const start=Math.min(end,text.startsWith('\n\n',tab.after)?tab.after+2:tab.after);
    tabs.push({id:tab.id,title:tab.title,start,end});
  });
  return tabs;
}
// Puts tabs back together: [{id, title, text}]. A lone unnamed tab is just its text.
export function writeTabs(tabs){
  return tabs.map((tab,i)=>{
    if(i===0&&!tab.id)return tab.text;
    return tabLine(tab.id,tab.title)+(tab.text?'\n\n'+tab.text:'');
  }).join('\n\n');
}
export const splitTabs=text=>readTabs(text).map(tab=>({id:tab.id,title:tab.title,text:text.slice(tab.start,tab.end)}));
export const tabName=(tab,i)=>tab.title||'Tab '+(i+1);
// One tab's text, or the first tab's when that one is gone.
export function tabText(text,id){
  const tabs=readTabs(text),tab=tabs.find(each=>each.id===id)??tabs[0];
  return text.slice(tab.start,tab.end);
}
export function setTabText(text,id,value){
  const tabs=splitTabs(text),tab=tabs.find(each=>each.id===id)??tabs[0];
  tab.text=value;
  return writeTabs(tabs);
}
// Search and previews read tab names as words.
export const tabsAsWords=text=>String(text).replace(marker,(_,before,id,title)=>before+decode(title));
