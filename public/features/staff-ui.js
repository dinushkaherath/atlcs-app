import {confirmAction,esc,iconButton,showDialog} from '../ui.js';
import {staffRefreshVersion} from '../api.js';
import {bindForm,hasUnsavedInput,protectDialog,protectInput} from './forms.js';
import {addDays,clock,groups,hours,weekStart} from '../staff-calc.js';

export const staffDataChanged=(before,after)=>JSON.stringify(before)!==JSON.stringify(after);

// Only the mounted, visible screen polls. Recheck after each read so a response
// started before a local edit or gesture cannot replace the newer view.
export function watchStaff(content,{active,signal,ready=()=>true,allowDialog=()=>false,interval=10000},refresh){
  if(signal.aborted)return;
  const listen={signal},pointers=new Set();
  let running=false,interaction=0;
  content.addEventListener('pointerdown',event=>{pointers.add(event.pointerId);interaction++;},listen);
  for(const type of ['pointerup','pointercancel'])window.addEventListener(type,event=>pointers.delete(event.pointerId),{capture:true,...listen});
  for(const type of ['input','change','click','submit','keydown'])content.addEventListener(type,()=>{interaction++;},{capture:true,...listen});
  window.addEventListener('blur',()=>pointers.clear(),listen);
  const available=()=>active()&&!signal.aborted&&!document.hidden&&navigator.onLine!==false&&!pointers.size&&
    !content.inert&&!hasUnsavedInput(content)&&![...document.querySelectorAll('dialog[open]')].some(dialog=>!allowDialog(dialog))&&ready();
  async function check(){
    const version=staffRefreshVersion(),started=interaction;
    if(running||version===null||!available())return;
    running=true;
    try{await refresh(()=>available()&&version===staffRefreshVersion()&&started===interaction);}
    catch{/* Keep the current view on a transient failure. */}
    finally{running=false;}
  }
  const timer=setInterval(check,interval);
  signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
  document.addEventListener('visibilitychange',check,listen);
  document.addEventListener('close',check,{capture:true,...listen});
  window.addEventListener('focus',check,listen);
  window.addEventListener('online',check,listen);
  return check;
}

export function redrawStaff(content,draw){
  const focused=document.activeElement;
  const attributes=focused&&content.contains(focused)?[...focused.attributes].filter(({name})=>
    ['id','name','href','aria-label'].includes(name)||name.startsWith('data-')):[];
  draw();
  if(focused?.isConnected||document.activeElement!==document.body||!attributes.length)return;
  const selector=focused.localName+attributes.map(({name,value})=>`[${name}="${CSS.escape(value)}"]`).join('');
  const matches=content.querySelectorAll(selector);
  if(matches.length===1)matches[0].focus({preventScroll:true});
}

export const button=(label,action,attrs='',style='outline')=>`<button type="button" class="button ${style}" data-act="${action}" ${attrs}>${esc(label)}</button>`;
export const option=(value,label,selected)=>`<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(label)}</option>`;
export function additionalStaffField(me,selected=[],label='Additional staff'){
  const choices=(me.staff??[]).filter(person=>person.id!==me.user);
  if(!choices.length)return '';
  return `<details class="staff-additional"><summary>${esc(label)}${selected.length?' ('+selected.length+')':''}</summary>
    <div class="staff-row" data-staff-picker="${esc(label)}">${choices.map(person=>{
      const pressed=selected.includes(person.id);
      return `<input hidden type="checkbox" name="additionalStaff" value="${esc(person.id)}" ${pressed?'checked':''}>
        <button class="button outline" type="button" aria-pressed="${pressed}">${esc(person.name)}</button>`;
    }).join('')}</div></details>`;
}
export function refreshStaffPicker(root){
  const picker=root.querySelector('[data-staff-picker]');
  if(!picker)return;
  for(const box of picker.querySelectorAll('input'))box.nextElementSibling.setAttribute('aria-pressed',String(box.checked));
  const count=picker.querySelectorAll(':checked').length;
  picker.previousElementSibling.textContent=picker.dataset.staffPicker+(count?' ('+count+')':'');
}
export function bindStaffPicker(root){
  const picker=root.querySelector('[data-staff-picker]');
  if(!picker)return;
  picker.onclick=event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const field=button.previousElementSibling;
    field.click();
    refreshStaffPicker(root);
  };
}
export function activityStaffNames(me,entry){
  if(!entry.staffIds?.length)return '';
  return [entry.organizer_id??me.user,...entry.staffIds].map(id=>me.staff?.find(person=>person.id===id)?.name??'Former staff member').join(', ');
}
export const staffSheetRoute=(owner,term,week,entry)=>`#team/sheet/person/${owner}/${week}/${term}${entry?'/'+entry:''}`;
export const localDate=date=>date.slice(5).replace('-','/');
export function weekLabel(term,week,compact=false){
  const start=weekStart(term,week),end=addDays(start,6);
  const dateLabel=compact?date=>localDate(date).replace(/(^|\/)0/g,'$1'):localDate;
  return `Week ${week} · ${dateLabel(start)}–${dateLabel(end)}`;
}
export const weekOptions=(term,selected,compact=false)=>Array.from({length:term.weeks},(_,i)=>option(i+1,weekLabel(term,i+1,compact),selected)).join('');
export const timeInput=minute=>`${String(Math.floor(minute/60)%24).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
export const timeValue=value=>{const [hour,minute]=String(value).split(':').map(Number);return hour*60+minute;};
export const staffTime=value=>{const minute=timeValue(value);return minute<240?minute+1440:minute;};
export const stat=(value,label,low=false)=>`<div class="staff-stat"><strong ${low?'class="staff-low"':''}>${esc(value)}</strong><small>${esc(label)}</small></div>`;
export const table=(columns,rows)=>`<div class="staff-table-wrap" tabindex="0"><table class="staff-table"><thead><tr>${columns.map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
export const tr=(values,attrs='')=>`<tr ${attrs}>${values.map((value,i)=>i===0?`<th scope="row">${value}</th>`:`<td>${value}</td>`).join('')}</tr>`;
export const low=(value,isLow)=>isLow?`<span class="staff-low">${value}</span>`:value;
export const categoryLabel=category=>category?`${category.code} · ${category.name}`:'Uncategorized';
export const color=value=>/^#[0-9a-f]{6}$/i.test(value)?value:'#777777';
export const shepherdingCategoryId=categories=>(categories.find(category=>category.name.trim().toLowerCase()==='shepherding')
  ??categories.find(category=>category.code==='SHP'))?.id;

export function categoryOptions(categories,selected){
  return groups.map(([id,name])=>{
    const choices=categories.filter(category=>category.group_name===id&&(!category.archived_at||category.id===selected));
    return choices.length?`<optgroup label="${name}">${choices.map(category=>option(category.id,categoryLabel(category),selected)).join('')}</optgroup>`:'';
  }).join('');
}
export const legend=categories=>`<div class="staff-legend staff-category-legend">${groups.map(([id,name])=>{
  const visible=categories.filter(category=>!category.archived_at&&category.group_name===id);
  return visible.length?`<strong>${name}</strong>`+visible.map(category=>
    `<span style="--activity:${color(category.color)}"><i></i><strong>${esc(category.code)}</strong> ${esc(category.name)}</span>`).join(''):'';
}).join('')}</div>`;
export const durationOptions=(selected,max=1440)=>Array.from({length:Math.floor(max/5)},(_,i)=>{
  const min=(i+1)*5,h=Math.floor(min/60),m=min%60;
  return option(min,[h?`${h} hr`:'',m?`${m} min`:''].filter(Boolean).join(' '),selected);
}).join('');
export const timeRange=entry=>`${clock(entry.start_minute)} – ${clock(entry.end_minute)}`;
export const hourLabel=(value,format)=>hours(value,format)+(value==null||format==='hm'?'':'h');

export function modal(host,title,body,headerAction=iconButton('x','Close',{attributes:'data-dismiss'})){
  const dialog=document.createElement('dialog');
  dialog.className='staff-dialog';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML=`<div class="staff-row staff-between"><h2>${esc(title)}</h2>${headerAction}</div>${body}`;
  host.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  return dialog;
}
export async function confirmEmptyAppointmentDelete(picker){
  const remove=await confirmAction('Select at least one student to save this appointment, or delete the appointment.',{label:'Delete appointment',danger:true});
  if(!remove)picker?.querySelector('input')?.focus({preventScroll:true});
  return remove;
}
export function formDialog(host,title,fields,save,{label='Save',submitIcon,headerSubmitLabel,actions='',mount,extra,confirmDiscard}={}){
  const formId=headerSubmitLabel?'staff-form-'+crypto.randomUUID():null;
  const dialog=modal(host,title,`<form class="stack staff-form"${formId?` id="${formId}"`: ''}>${fields}<p class="muted" role="status"></p>
    <div class="staff-row staff-between staff-form-actions"><div class="staff-row">${actions}</div><div class="staff-row">
    <button type="button" class="button outline" data-cancel>Cancel</button>${submitIcon?iconButton(submitIcon,label,{type:'submit'}):`<button type="submit" class="button primary">${esc(label)}</button>`}</div></div></form>`,
    formId?iconButton('check',headerSubmitLabel,{type:'submit',attributes:`form="${formId}"`}):undefined);
  const form=dialog.querySelector('form'),guard=protectInput(form,{extra});
  const cancel=form.querySelector('[data-cancel]');
  protectDialog(dialog,{discard:()=>confirmDiscard?.(form)??guard.discard()},{closeButton:cancel});
  const dismiss=dialog.querySelector('[data-dismiss]');
  if(dismiss)dismiss.onclick=cancel.onclick;
  bindForm(form,async data=>{await save(data,form,dialog);guard.saved();dialog.close();});
  bindStaffPicker(form);
  mount?.(form,dialog);
  showDialog(dialog);
  return dialog;
}

export function download(name,value,type='text/csv'){
  const url=URL.createObjectURL(new Blob([value],{type:type+';charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}

export function suggestions(input,items,onSelect){
  const list=document.createElement('div');
  list.className='staff-suggestions';
  list.hidden=true;
  input.autocomplete='off';
  input.parentElement.append(list);
  let matches=[],cursor=-1;
  function draw(){
    const query=input.value.trim().toLowerCase();
    matches=items.filter(item=>item.label.toLowerCase().includes(query)&&item.label.toLowerCase()!==query).slice(0,6);
    list.innerHTML=matches.map((item,i)=>`<button type="button" data-suggestion="${i}">${esc(item.label)} <small>${esc(item.detail??'')}</small></button>`).join('');
    list.hidden=!matches.length;
    cursor=-1;
  }
  function pick(index){
    const item=matches[index];
    if(!item)return;
    input.value=item.label;
    list.hidden=true;
    onSelect(item);
  }
  input.addEventListener('focus',draw);
  input.addEventListener('input',draw);
  input.addEventListener('blur',()=>{list.hidden=true;});
  list.addEventListener('pointerdown',event=>{
    const candidate=event.target.closest('[data-suggestion]');
    if(candidate){event.preventDefault();pick(Number(candidate.dataset.suggestion));}
  });
  input.addEventListener('keydown',event=>{
    if(list.hidden)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();list.hidden=true;}
    if(['ArrowUp','ArrowDown'].includes(event.key)){
      event.preventDefault();
      cursor=(cursor+matches.length+(event.key==='ArrowDown'?1:cursor<0?0:-1))%matches.length;
      [...list.children].forEach((item,index)=>item.classList.toggle('current',index===cursor));
    }
    if(event.key==='Enter'&&cursor>=0){event.preventDefault();pick(cursor);}
  });
}
