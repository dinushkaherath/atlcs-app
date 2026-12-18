import {api,staffEditHistory,staffDeviceAccount,staffRefreshVersion} from '../api.js';
import {confirmAction,esc,iconButton,keyboardShortcutsEnabled,notice} from '../ui.js';
import {hasUnsavedInput,jsonRequest} from './forms.js';
import {internalTeamPart} from '../team-routes.js';

// Only this tab holds the short-lived snapshots. Never write contact or note text to storage.
let history;
// Marks a change the page already shows, so replay skips its full refresh.
const local=Symbol('shown');
const changed=()=>window.dispatchEvent(new Event('acs-team-history'));
export function forgetTeamHistory(){history=null;}
// Each tab keeps its own Undo and Redo, so undoing on My day never reaches back into a Library change.
// A tab is a Team footer tab, or one of the Today or Coordination sub-tabs.
export function historyTab(part){
  // #team addresses use the visible names; translate them to the staff section names first.
  const text=String(part),visible=/^#team(?=[/?]|$)/.test(text);
  const path=visible?internalTeamPart(text.replace(/^#team\/?/,'').split('?')[0]):text.replace(/^#?(staff\/?)?/,'');
  const [section='',sub='']=path.split(/[/?]/);
  if(section===''||section==='today')return sub==='team'?'today/team':'today';
  if(section==='coor')return 'coor/'+(['calendar','library'].includes(sub)?sub:'planning');
  if(section==='calendar'&&sub==='team')return 'calendar/team';
  return section;
}
function current(tab=historyTab(location.hash)){
  const account=staffDeviceAccount();
  if(history?.account!==account)history={account,tabs:new Map()};
  if(!history.tabs.has(tab))history.tabs.set(tab,{undo:[],redo:[],busy:false,error:''});
  return history.tabs.get(tab);
}
const live=(state,tab)=>history?.tabs.get(tab)===state;
function record(user,description,before,after,apply){
  const state=current();
  if(!user||history.account!==user)return;
  state.undo.push({description,before,after,apply});
  if(state.undo.length>60)state.undo.shift();
  state.redo.length=0;
  state.error='';
  changed();
}

export function rememberEdit(user,description,path,previous,saved,before,after,method='PUT',key=path){
  if(!Number.isInteger(saved?.revision)||!Number.isInteger(previous?.revision))return;
  if(previous.revision>=0&&saved.revision!==previous.revision+1)return;
  const values=structuredClone([before,after]);
  record(user,description,{[key]:previous.revision},{[key]:saved.revision},async(redo,expected)=>{
    const value=values[Number(redo)];
    await api('staff/'+path,jsonRequest(value===null?'DELETE':method,{...value,revision:expected[key]}));
    // Some endpoints read back the row after committing. Never adopt a later writer's revision.
    return {[key]:expected[key]+1};
  });
}

export function rememberTask(user,task,saved,action){
  const item=task??saved,name=item.title??item.text;
  const path=(item.project_id?'coord/tasks/':'todos/')+item.id;
  const fields=row=>item.project_id?{text:row.text,due_date:row.due_date,assignee_id:row.assignee_id,assignee_name:row.assignee_name}:
    {assignee_id:row.assignee_id,due_at:row.due_at};
  if(action==='add'||action==='delete'){
    const add=action==='add';
    rememberEdit(user,(add?'Added':'Deleted')+' task · '+name,path,task??{revision:-1},saved,add?null:{restore:true},add?{restore:true}:null);
  }else if(action==='edit')rememberEdit(user,'Edited task · '+name,path,task,saved,fields(task),fields(saved));
  else{
    const done=Boolean(saved.done_at??saved.done);
    rememberEdit(user,(done?'Completed':'Reopened')+' task · '+name,path,task,saved,{done:!done},{done});
  }
}

export function rememberFiles(user,description,rows,before,after,created=false){
  const ids=rows.map(row=>row.id);
  const versions=delta=>Object.fromEntries(rows.map(row=>[row.id,row.revision+delta]));
  record(user,description,versions(created?-1:0),versions(created?0:1),async(redo,expected)=>{
    const fields=redo?after:before;
    // An open Library shows the change at once, and its live check then brings the saved rows.
    const applied={ids,fields,handled:false};
    window.dispatchEvent(new CustomEvent('acs-library-history',{detail:applied}));
    try{await api('staff/library',jsonRequest('PUT',{ids,expected,...fields}));}
    catch(error){
      if(applied.handled)window.dispatchEvent(new Event('acs-library-resync'));
      throw error;
    }
    return Object.fromEntries(ids.map(id=>[id,expected[id]+1]).concat(applied.handled?[[local,true]]:[]));
  });
}

// Only propagate a new revision through an unbroken chain of our own changes.
// A gap means someone else edited the record and the older command must conflict.
export function advanceHistory(source,destination,redo,versions){
  const change=source.pop(),side=redo?'after':'before',opposite=redo?'before':'after';
  for(const [key,revision] of Object.entries(versions)){
    const adjacent=source.findLast(item=>Object.hasOwn(item[opposite],key));
    if(adjacent&&adjacent[opposite][key]===change[side][key])adjacent[opposite][key]=revision;
    change[side][key]=revision;
  }
  destination.push(change);
}

export function mountTeamHistory(host,{active,signal,refresh,part=location.hash}){
  const tab=historyTab(part);
  const dock=document.createElement('aside');
  dock.className='staff-dock team-history';
  dock.setAttribute('aria-label','Team edit history');
  host.append(dock);
  const state=current(tab);
  function draw(){
    if(!active()||!live(state,tab))return;
    const undo=state.undo.at(-1),redo=state.redo.at(-1);
    dock.hidden=!undo&&!redo;
    const action=(name,item)=>iconButton(name.toLowerCase(),name,{attributes:'data-history="'+name+'" title="'+esc(name+(item?' · '+item.description:''))+'"'+(!item||state.busy?' disabled':'')});
    dock.innerHTML=`<div class="staff-history-note" role="status">${state.error?esc(state.error):[
      undo?'Undo · '+esc(undo.description):'',redo?'Redo · '+esc(redo.description):''
    ].filter(Boolean).join('<br>')}</div><div class="staff-history">
    ${action('Undo',undo)}${action('Redo',redo)}${state.error?'<button class="button outline" data-history="Skip">Skip</button>':''}</div>`;
  }
  async function replay(redo,skip=false){
    if(!active()||!live(state,tab)||state.busy)return;
    const source=redo?state.redo:state.undo,destination=redo?state.undo:state.redo;
    const change=source.at(-1);
    if(!change)return;
    if(skip){source.pop();state.error='';draw();return;}
    if(hasUnsavedInput(host)||staffRefreshVersion()===null||document.querySelector('dialog[open]')){
      notice('Finish your current edit before using history.');return;
    }
    state.busy=true;state.error='';draw();
    try{
      const revisions=await change.apply(redo,redo?change.before:change.after);
      if(!live(state,tab)||!revisions)return;
      const shown=revisions[local]===true;delete revisions[local];
      if(source.at(-1)!==change){state.undo=[];state.redo=[];}
      else advanceHistory(source,destination,redo,revisions);
      window.dispatchEvent(new Event('acs-todos-changed'));
      if(!shown&&active()&&!hasUnsavedInput(host)&&!document.querySelector('dialog[open]'))await refresh();
    }catch(error){
      state.failedRedo=redo;
      state.error=(redo?'Redo':'Undo')+' failed · '+error.message;
    }finally{state.busy=false;changed();}
  }
  dock.onclick=event=>{
    const action=event.target.closest('button')?.dataset.history;
    if(action)void replay(action==='Skip'?state.failedRedo:action==='Redo',action==='Skip');
  };
  window.addEventListener('acs-team-history',draw,{signal});
  document.addEventListener('keydown',event=>{
    if(!active()||event.defaultPrevented||event.isComposing||!keyboardShortcutsEnabled()||event.altKey||!(event.ctrlKey||event.metaKey)||
      document.querySelector('dialog[open]')||event.target.closest?.('textarea,input:not([type=checkbox]),select,[contenteditable]'))return;
    const key=event.key.toLowerCase();
    if(key!=='z'&&key!=='y')return;
    event.preventDefault();
    if(!event.repeat)void replay(key==='y'||event.shiftKey);
  },{signal});
  draw();
}

const diffFields=['date','start_minute','end_minute','category_id','title','note','person','status','source','event_id'];
const linkedIds=entry=>(entry.students??[]).map(student=>student.id).sort();
const studentOutcomes=entry=>Object.fromEntries([...(entry.students??[])].sort((a,b)=>a.id.localeCompare(b.id))
  .map(s=>[s.id,{attendance:s.attendance??null,rescheduled_at:s.rescheduled_at??null}]));
export const sameBlock=(a,b)=>diffFields.every(key=>(a[key]??null)===(b[key]??null))&&JSON.stringify([...(a.staffIds??[])].sort())===JSON.stringify([...(b.staffIds??[])].sort())&&JSON.stringify(studentOutcomes(a))===JSON.stringify(studentOutcomes(b));
export function changesBetween(before,after){
  const old=new Map(before.map(entry=>[entry.id,entry]));
  const ids=new Set(after.map(entry=>entry.id));
  return [
    ...before.filter(entry=>!ids.has(entry.id)).map(({id,revision})=>({id,revision,remove:true})),
    ...after.filter(entry=>!old.has(entry.id)||!sameBlock(entry,old.get(entry.id))).map(entry=>({
      ...entry,revision:old.get(entry.id)?.revision??0,restore_source:entry.source,
      ...(entry.students?.length||old.get(entry.id)?.students?.length?{studentIds:linkedIds(entry),studentOutcomes:studentOutcomes(entry)}:{})
    }))
  ];
}

export function rememberSchedule(user,term,description,change){
  const sheet=staffEditHistory(user,term);
  change.historyId=crypto.randomUUID();
  sheet.record(change);
  record(user,description,{},{},async redo=>{
    const source=redo?sheet.redo:sheet.undo,destination=redo?sheet.undo:sheet.redo;
    const item=source.at(-1);
    if(item?.historyId!==change.historyId)throw new Error('The Sheet history changed. Review the latest action in Sheet.');
    const from=[redo?item.before:item.after].flat(),to=[redo?item.after:item.before].flat();
    const weeks=await Promise.all(from.map(async(row,index)=>{
      const live=await api('staff/weeks/'+term+'/'+row.week);
      if(live.submitted_at||changesBetween(live.entries,row.entries).length)throw new Error('The schedule changed or is locked. Review Sheet.');
      return {week:row.week,revision:live.revision,changes:changesBetween(live.entries,to[index].entries)};
    }));
    if(weeks.some(week=>week.changes.some(edit=>edit.remove))&&
      !await confirmAction('Remove these scheduled activities, including any shared copies and attendance marks?',{label:'Remove activities',danger:true}))return null;
    if(staffDeviceAccount()!==user||source.at(-1)!==item)throw new Error('Review your current schedule before trying again.');
    const saved=[await api('staff/entries/weeks',jsonRequest('POST',{term_id:term,weeks}))].flat();
    if(source.at(-1)===item){
      source.pop();
      destination.push({...item,[redo?'after':'before']:item.kind==='range'?saved:saved[0]});
      sheet.save();
    }
    return {};
  });
}
