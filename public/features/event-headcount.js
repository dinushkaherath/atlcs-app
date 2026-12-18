// Upper Room headcount: the old Google Sheet as a roll call. Totals on top, then a checklist
// per group (GT, Other college-age, Team, Community Saints), brothers and sisters side by side.
import {api} from '../api.js';
import {confirmAction,esc,icon,iconButton,notice,showDialog} from '../ui.js';
import {headcountGenders,headcountGroupLabel,headcountGroups,headcountTotals,isNewIn,schoolYearLabel} from '../headcount-calc.js';
import {jsonRequest,protectDialog,protectInput} from './forms.js';

const pct=value=>Math.round(value*100)+'%';

function totalsTable(totals){
  const rows=[
    ['GT New',totals.gtNew],['GT (New + not new)',totals.gt],['Other college-age',totals.college],
    ['Community Saints',totals.community],['Team',totals.team],['College total',totals.collegeTotal],['Total',totals.total]
  ];
  return '<table class="headcount-totals-table"><thead><tr><th scope="col"><span class="visually-hidden">Group</span></th><th scope="col">Bro</th><th scope="col">Sis</th><th scope="col">Total</th></tr></thead><tbody>'+
    rows.map(([label,cell])=>'<tr'+(label==='Total'?' class="headcount-total-row"':'')+'><th scope="row">'+esc(label)+'</th><td>'+cell.brother+'</td><td>'+cell.sister+'</td><td>'+cell.total+'</td></tr>').join('')+'</tbody></table>';
}

// host: an element in the roll call page. eventId: the occurrence. Returns {refresh}.
export async function mountHeadcount(host,eventId,{initial,dialogs=host}={}){
  let view=initial??await api('events/'+encodeURIComponent(eventId)+'/headcount');
  const pending=new Set();
  let filter='',closed=false,timer;
  let refreshRevision=0,refreshQueued=false;
  host.innerHTML=`<section class="headcount stack" aria-label="Upper Room headcount">
    <div class="headcount-summary" data-summary aria-live="polite"></div>
    <div class="headcount-tools">
      <label class="field headcount-find">Find a name<input type="search" data-find placeholder="Type a name" autocomplete="off"></label>
      <button type="button" class="button outline" data-add>${icon('personPlus')}Add someone</button>
    </div>
    <p role="status" class="muted" data-status></p>
    <div class="headcount-groups" data-groups></div>
  </section>`;
  const summary=host.querySelector('[data-summary]'),groups=host.querySelector('[data-groups]'),status=host.querySelector('[data-status]');
  const find=host.querySelector('[data-find]');
  const readOnly=()=>view.archivedAt!=null;
  const byKey=key=>view.people.find(person=>person.key===key);

  function drawSummary(){
    const totals=headcountTotals(view.people,view.schoolYear);
    summary.innerHTML=`<div class="headcount-headline">
        <p><strong>${totals.total.total}</strong> here <span class="muted">· ${totals.total.brother} brothers · ${totals.total.sister} sisters</span></p>
        <p class="muted">GT is ${pct(totals.gtShare)} of the room · ${totals.possibleTotal.total} on the list${totals.guests.total?' · '+totals.guests.total+' guest'+(totals.guests.total===1?'':'s')+' not counted':''}</p>
      </div>
      <details class="headcount-totals"><summary>Totals by group</summary>${totalsTable(totals)}</details>`;
  }

  function personRow(person){
    const here=person.status==='present';
    const isNew=person.group==='gt'&&isNewIn(person,view.schoolYear);
    return `<li class="headcount-person${here?' is-here':''}" data-person="${esc(person.key)}">
      <label><input type="checkbox" data-check="${esc(person.key)}"${here?' checked':''}${readOnly()||pending.has(person.key)?' disabled':''}>
        <span class="headcount-name">${esc(person.name)}</span>${isNew?'<span class="headcount-new">New</span>':''}${person.archived?'<span class="headcount-note">Off the list</span>':''}</label>
      ${iconButton('edit','Edit '+person.name,{attributes:`data-edit="${esc(person.key)}"`})}
    </li>`;
  }

  const collapsedGroups=new Set();
  const searchCollapsed=new Set();
  function groupPanel(key,label,count,content,breakdown=''){
    const collapsed=filter?searchCollapsed:collapsedGroups;
    return `<details class="headcount-group" data-group="${key}"${collapsed.has(key)?'':' open'}>
      <summary><h2>${esc(label)} <span class="headcount-count">${count}</span></h2>${breakdown}</summary>${content}</details>`;
  }

  function drawGroups(nextFilter=filter){
    const collapsed=filter?searchCollapsed:collapsedGroups;
    for(const section of groups.querySelectorAll('details[data-group]')){
      if(section.open)collapsed.delete(section.dataset.group);
      else collapsed.add(section.dataset.group);
    }
    if(nextFilter!==filter)searchCollapsed.clear();
    filter=nextFilter;
    const match=person=>!filter||person.name.toLowerCase().includes(filter);
    const sections=headcountGroups.map(group=>{
      const people=view.people.filter(person=>person.group===group.key);
      if((!people.length&&group.key!=='gt')||(filter&&!people.some(match)))return '';
      const counts=[...headcountGenders,{key:'',label:'Not set'}].map(gender=>{
        const list=people.filter(person=>(person.gender||'')===gender.key);
        return {...gender,list,here:list.filter(person=>person.status==='present').length};
      }).filter(({key,list})=>key||list.length);
      const columns=counts.map(({label,list,here})=>{
        const shown=list.filter(match);
        return `<div class="headcount-column"><h3>${esc(label)} <span class="headcount-count">${here}<span class="muted">/${list.length}</span></span></h3>
          ${shown.length?'<ul class="headcount-list">'+shown.map(personRow).join('')+'</ul>':'<p class="muted">'+(list.length?'No matches.':'No one yet.')+'</p>'}</div>`;
      }).join('');
      const here=people.filter(person=>person.status==='present').length;
      const count=`${here}/${people.length} here`;
      const breakdown=`<span class="headcount-breakdown">${counts.map(({label,list,here})=>
        `<span>${esc(label)} ${here}/${list.length}</span>`).join('')}</span>`;
      return groupPanel(group.key,group.label,count,`<div class="headcount-columns">${columns}</div>`,breakdown);
    }).join('');
    const guests=view.guests.filter(guest=>guest.status==='present'&&match(guest));
    groups.innerHTML=sections+(guests.length?groupPanel('guests','Guests',guests.length+' here',`
      <p class="muted">Walk-ins and others checked in below. They aren't in the totals, like the sheet's side list.</p>
      <ul class="headcount-list headcount-guests">${guests.map(guest=>'<li>'+esc(guest.name)+'</li>').join('')}</ul>`):'')||'<p class="muted">No matches.</p>';
  }
  const draw=()=>{drawSummary();drawGroups();};

  async function refresh(){
    if(closed)return;
    refreshQueued=true;
    if(pending.size)return;
    const revision=++refreshRevision;
    try{
      const next=await api('events/'+encodeURIComponent(eventId)+'/headcount');
      if(closed||revision!==refreshRevision)return;
      if(!next.enabled)return host.dispatchEvent(new CustomEvent('headcount-disabled'));
      view=next;
      const focused=document.activeElement?.dataset?.check;
      const focusedGroup=groups.contains(document.activeElement)&&document.activeElement.closest('summary')?.parentElement.dataset.group;
      draw();
      if(focused)groups.querySelector(`[data-check="${CSS.escape(focused)}"]`)?.focus();
      if(focusedGroup)groups.querySelector(`[data-group="${CSS.escape(focusedGroup)}"] > summary`)?.focus({preventScroll:true});
      status.textContent='';
    }catch(error){if(!closed&&revision===refreshRevision)status.textContent=error.message;}
    finally{if(revision===refreshRevision)refreshQueued=false;}
  }

  groups.addEventListener('change',async change=>{
    const box=change.target.closest('[data-check]');
    if(!box)return;
    const person=byKey(box.dataset.check);
    if(!person)return;
    const previous={status:person.status,revision:person.revision};
    person.status=box.checked?'present':'unmarked';
    pending.add(person.key);
    refreshRevision++;
    drawSummary();
    box.closest('.headcount-person').classList.toggle('is-here',box.checked);
    try{
      const saved=await api('events/'+encodeURIComponent(eventId)+'/headcount',jsonRequest('PUT',{key:person.key,status:person.status,revision:previous.revision}));
      Object.assign(person,{status:saved.status,revision:saved.revision});
    }catch(error){
      // Someone else changed this person at the same time: show what they saved.
      const latest=error.current;
      if(latest){Object.assign(person,{status:latest.status,revision:latest.revision});notice(person.name+' was just updated on another device.');}
      else{Object.assign(person,previous);notice(error.message);}
    }finally{
      pending.delete(person.key);
      if(!closed){draw();groups.querySelector(`[data-check="${CSS.escape(person.key)}"]`)?.focus({preventScroll:true});}
      if(refreshQueued&&!pending.size)void refresh();
    }
  });

  find.addEventListener('input',()=>drawGroups(find.value.trim().toLowerCase()));
  groups.addEventListener('click',click=>{
    const key=click.target.closest('[data-edit]')?.dataset.edit;
    if(key)openEditor(byKey(key));
  });
  host.querySelector('[data-add]').onclick=()=>openEditor(null);

  function openEditor(shown){
    // Edit the person's list details, not what an earlier check-in counted them as.
    const person=shown?.list?{...shown,...shown.list}:shown;
    const team=person?.key.startsWith('u:');
    const dialog=document.createElement('dialog');
    dialog.className='headcount-editor';
    dialog.setAttribute('aria-label',person?'Edit '+person.name:'Add someone to the list');
    const isNew=person?isNewIn(person,view.schoolYear):true;
    dialog.innerHTML=`<form method="dialog">
      <div class="dialog-head"><h2>${person?'Edit '+esc(person.name):'Add someone to the list'}</h2>${iconButton('x','Close')}</div>
      <div class="dialog-content stack">
        ${team?'<p class="muted">Team is everyone with a staff role. To count them in another group, add them to the Students directory with that group.</p>':
          `<label class="field">Name<input name="name" required maxlength="100" value="${esc(person?.name??'')}" autocomplete="off"></label>
           ${person?'':'<p class="muted headcount-lookup-status" role="status" data-student-status></p><ul class="headcount-list headcount-lookup" aria-label="Students directory matches" data-student-results hidden></ul>'}
           <label class="field">Group<select name="group">${headcountGroups.map(group=>`<option value="${group.key}"${(person?.group??'gt')===group.key?' selected':''}>${esc(group.label)}</option>`).join('')}</select></label>`}
        ${shown?.list?'<p class="muted">This week counts them as '+esc(headcountGroupLabel(shown.group))+'. Changes apply to the list and to future check-ins.</p>':''}
        <fieldset class="headcount-gender"><legend>Brother or sister</legend><div class="headcount-choice">
          ${headcountGenders.map(gender=>`<label><input type="radio" name="gender" value="${gender.key}"${person?.gender===gender.key?' checked':''} required>${gender.one}</label>`).join('')}</div></fieldset>
        ${team?'':`<label class="check-field"><input type="checkbox" name="isNew"${isNew?' checked':''}> New this school year (${schoolYearLabel(view.schoolYear)})</label>`}
        <p role="status" class="form-error" data-error></p>
      </div>
      <div class="form-actions">
        ${person&&!team?'<button type="button" class="button outline danger" data-remove>Take off the list</button>':''}
        <button type="submit" class="button primary">${person?'Save':'Add'}</button>
      </div></form>`;
    const form=dialog.querySelector('form'),error=dialog.querySelector('[data-error]');
    const changes=protectInput(form);
    protectDialog(dialog,changes,{closeButton:dialog.querySelector('.dialog-head button')});
    const nameInput=form.elements.namedItem('name');
    let selectedStudent,lookupTimer,lookupRequest,matches=[];
    if(!person){
      const results=dialog.querySelector('[data-student-results]');
      const lookupStatus=dialog.querySelector('[data-student-status]');
      nameInput.placeholder='Search Students or enter a new name';
      nameInput.addEventListener('keydown',event=>{
        if(event.key!=='ArrowDown'||results.hidden)return;
        const first=results.querySelector('button:enabled');
        if(first){event.preventDefault();first.focus();}
      });
      nameInput.addEventListener('input',()=>{
        selectedStudent=undefined;
        clearTimeout(lookupTimer);
        lookupRequest?.abort();
        results.hidden=true;
        results.replaceChildren();
        matches=[];
        lookupStatus.textContent='';
        const term=nameInput.value.trim();
        if(!term)return;
        const request=new AbortController();
        lookupRequest=request;
        lookupTimer=setTimeout(async()=>{
          try{
            const data=await api('events/'+encodeURIComponent(eventId)+'/headcount?students='+encodeURIComponent(term),{signal:request.signal});
            if(request.signal.aborted)return;
            matches=data.students;
            results.innerHTML=matches.map((student,index)=>{
              const details=[student.campus,student.classYear,student.listed?'Already on the list':''].filter(Boolean).join(' · ');
              return `<li><button class="button outline" type="button" data-student="${index}"${student.listed?' disabled':''}>
                <span>${esc(student.name)}</span>${details?`<small class="muted">${esc(details)}</small>`:''}</button></li>`;
            }).join('');
            results.hidden=!matches.length;
            lookupStatus.textContent=matches.length?'Students directory matches':'No matching students';
          }catch(failure){
            if(!request.signal.aborted)lookupStatus.textContent='Students directory search is unavailable.';
          }
        },180);
      });
      results.addEventListener('click',event=>{
        const button=event.target.closest('[data-student]');
        if(!button||button.disabled)return;
        selectedStudent=matches[Number(button.dataset.student)];
        nameInput.value=selectedStudent.name;
        if(selectedStudent.group)form.elements.group.value=selectedStudent.group;
        if(selectedStudent.gender)form.elements.gender.value=selectedStudent.gender;
        form.elements.isNew.checked=isNewIn(selectedStudent,view.schoolYear);
        lookupStatus.textContent='Selected from Students directory';
        results.hidden=true;
        nameInput.focus();
      });
    }
    async function save(extra={}){
      const data=new FormData(form);
      const priorYear=(person??selectedStudent)?.newYear??null;
      const body={key:person?.key,gender:data.get('gender')||'',...(team?{}:{
        studentId:selectedStudent?.id,name:String(data.get('name')??'').trim(),group:data.get('group'),
        newYear:data.get('isNew')?view.schoolYear:(priorYear!==view.schoolYear?priorYear:null)
      }),...extra};
      for(const button of dialog.querySelectorAll('button'))button.disabled=true;
      try{
        const next=await api('events/'+encodeURIComponent(eventId)+'/headcount',jsonRequest('POST',body));
        changes.saved();view=next;draw();dialog.close();
        notice(extra.remove?person.name+' is off the list. Past weeks still count them.':person?'Saved.':body.name+' is on the list.');
      }catch(failure){error.textContent=failure.message;for(const button of dialog.querySelectorAll('button'))button.disabled=false;}
    }
    form.onsubmit=submit=>{submit.preventDefault();if(form.reportValidity())void save();};
    dialog.querySelector('[data-remove]')?.addEventListener('click',async()=>{
      if(await confirmAction('Take '+person.name+' off the Upper Room list? Weeks they were counted stay in the statistics.',{label:'Take off the list',danger:true}))void save({remove:true,group:person.group});
    });
    dialog.addEventListener('close',()=>{
      clearTimeout(lookupTimer);
      lookupRequest?.abort();
      dialog.remove();
    },{once:true});
    dialogs.append(dialog);
    showDialog(dialog);
  }

  draw();
  if(readOnly())status.textContent='This event is archived, so its headcount is read-only.';
  const tick=()=>{if(!document.hidden)void refresh();};
  timer=setInterval(tick,8000);
  const panel=host.closest('#view > div')??host;
  panel.addEventListener('panelhide',()=>{closed=true;clearInterval(timer);},{once:true});
  return {refresh};
}

// Shown on an ordinary roll call: turn the grouped headcount on for this whole series.
export function headcountOffer(host,eventId,onEnabled){
  host.innerHTML=`<div class="headcount-offer"><p><strong>Weekly headcount</strong><br><span class="muted">Use the Upper Room checklist (GT, Other college-age, Team and Community Saints, with brothers and sisters) for every week of this event.</span></p>
    <button type="button" class="button outline" data-enable>Use the weekly headcount</button></div>`;
  host.querySelector('[data-enable]').onclick=async click=>{
    click.currentTarget.disabled=true;
    try{onEnabled(await api('events/'+encodeURIComponent(eventId)+'/headcount',jsonRequest('PATCH',{enabled:true})));}
    catch(error){notice(error.message);click.currentTarget.disabled=false;}
  };
}

export {headcountGroupLabel};
