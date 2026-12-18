import {rememberEdit,rememberSchedule} from './team-history.js';
import {studentExportDialog} from './student-export.js';
import {searchFields,sortFields,studentFilterDialog} from './student-filters.js';
import {thumbnailData} from './image-upload.js';
import {photoFrameDialog,photoFrameEditor} from './photo-frame.js';
import {bindPhotoPreviews} from './photo-viewer.js';
import {api} from '../api.js';
import {confirmAction,empty,esc,icon,iconButton,linkButton,notice,showDialog} from '../ui.js';
import {jsonRequest} from './forms.js';
import {appointmentCategoryId,addDays,clock,dayDistance,staffDay,staffZone,weekOfDate} from '../staff-calc.js';
import {timesheetClock} from './timesheet-zone.js';
import {additionalStaffField,button,confirmEmptyAppointmentDelete,durationOptions,formDialog,localDate,modal,option,redrawStaff,shepherdingCategoryId,staffDataChanged,table,timeRange,tr,watchStaff} from './staff-ui.js';

const read=path=>api('staff/'+path);
const write=(path,method,data)=>api('staff/'+path,jsonRequest(method,data));
const safeId=/^[a-f0-9-]{36}$/;
const when=value=>new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium'}).format(value);
const archivedLabel=item=>item.label+(item.retired_at?' · Retired':'');
function choices(options,kind,selected){
  return [option('','None',selected),...options.filter(value=>value.kind===kind&&(!value.retired_at||value.id===selected))
    .map(value=>option(value.id,archivedLabel(value),selected))].join('');
}
export const studentPhotoUrl=student=>student?.has_photo?`/api/staff/students/${student.id}/photo?v=${student.revision}`:'';
function pictureMarkup(src,frame,viewable=false){
  if(!src)return '';
  const anchor=frame?`${Number(frame.x)}% ${Number(frame.y)}%`:'center';
  const style=`object-position:${anchor};transform-origin:${anchor};transform:scale(${(frame?.zoom??100)/100})`;
  const img=`<img src="${esc(src)}" alt="" style="${style}" loading="lazy">`;
  return viewable?`<button type="button" class="staff-student-picture" data-view-photo aria-label="View student profile picture" aria-haspopup="dialog">${img}</button>`:
    `<span class="staff-student-picture">${img}</span>`;
}
function studentPicture(student,viewable=false){
  return pictureMarkup(studentPhotoUrl(student),JSON.parse(student?.photo_frame||'null'),viewable);
}
const mergeFields={campus:'Campus',stage:'Stage',class_year:'Class year',phone:'Phone',email:'Email',account_id:'ACS member code'};

function reviewStudentMatches(host,matches,draft,meta){
  const display=value=>meta.options.find(option=>option.id===value)?.label??value;
  const alreadyLinked=matches.some(s=>draft.account_id&&s.account_id===draft.account_id);
  const cards=matches.map((student,index)=>{
    const details=[student.email,student.phone,display(student.campus),student.class_year,
      meta.staff?.find(person=>person.id===student.assigned_staff_id)?.name].filter(Boolean);
    const additions=Object.entries(mergeFields).filter(([field])=>!student[field]&&draft[field])
      .map(([field,label])=>label+' · '+display(draft[field]));
    if(!student.has_photo&&draft.photo)additions.push('Profile picture');
    const otherAccount=student.account_id&&draft.account_id&&student.account_id!==draft.account_id;
    const useLinked=alreadyLinked&&student.account_id!==draft.account_id;
    const editable=student.canEdit&&!student.archived_at&&!otherAccount&&!useLinked;
    return `<section class="panel stack"><h3>${esc(student.name)}${student.archived_at?' · Archived':''}</h3>
      <small>${details.map(esc).join(' · ')}</small>
      ${editable&&additions.length?`<p>Add to this record: ${additions.map(esc).join(', ')}</p>`:''}
      ${useLinked?'<p>The selected account belongs to another directory record listed here.</p>':otherAccount?'<p>This record is linked to a different ACS account.</p>':student.archived_at?'<p>Ask a player-coach to restore this record before using it.</p>':
        !editable&&draft.account_id&&!student.account_id?'':button(editable&&additions.length?'Same person · Merge details':'Same person · Use existing record','choose-match',`data-index="${index}"`)}
      ${!student.canEdit&&!student.archived_at?'<small>Only the assigned staff member or a player-coach can update these details.</small>':''}</section>`;
  }).join('');
  const dialog=modal(host,'Is this the same student?',`<p>A name, email, or ACS member code matches your entry. Merging fills empty fields and keeps the existing details, assignment, and history.</p>
    ${cards}<div class="staff-row">${button('Back to entry','back')}${alreadyLinked?'':button('Different person · Add separately','separate')}</div>`);
  return matchChoice(dialog,matches,'separate');
}

function matchChoice(dialog,matches,alternative){
  return new Promise(resolve=>{
    let choice=null;
    dialog.addEventListener('click',event=>{
      const control=event.target.closest('button');
      if(!control)return;
      choice=control.dataset.act==='choose-match'?matches[Number(control.dataset.index)]:control.dataset.act===alternative?alternative:null;
      dialog.close();
    });
    dialog.addEventListener('close',()=>resolve(choice),{once:true});
    showDialog(dialog);
  });
}

async function chooseStudentAccount(host,draft){
  if(draft.account_id?.trim())return draft;
  const {accounts}=await write('students/account-matches','POST',{name:draft.name,email:draft.email});
  if(!accounts.length)return draft;
  const cards=accounts.map((account,index)=>{
    const reason=account.emailMatch?(account.nameMatch?'Name and email match':'Email matches'):'Name matches';
    return `<section class="panel stack"><h3>${esc(account.name)}</h3><small>${reason} · ${esc(account.emailHint)}</small>
      ${button('Link this account','choose-match',`data-index="${index}"`)}</section>`;
  }).join('');
  const dialog=modal(host,'Link an existing ACS account?',`<p>Choose the account that belongs to ${esc(draft.name)}.</p>
    ${cards}<div class="staff-row">${button('Back to entry','back')}${button('Continue without linking','skip')}</div>`);
  const choice=await matchChoice(dialog,accounts,'skip');
  if(!choice)throw new Error('Your entry is ready to edit.');
  return choice==='skip'?draft:{...draft,account_id:choice.id};
}

async function addStudent(host,meta,draft){
  draft=await chooseStudentAccount(host,draft);
  let reviewed=[];
  for(;;){
    try{
      const result=await write('students','POST',{...draft,reviewed});
      if(meta.coach&&result)rememberEdit(meta.user,'Added student · '+result.name+' (undo archives)','students/'+result.id+'/archive',
        {revision:-1},result,{archived:true},{archived:false},'POST','students/'+result.id);
      return result;
    }
    catch(error){
      const matches=error.current?.matches;
      if(!Array.isArray(matches))throw error;
      const choice=await reviewStudentMatches(host,matches,draft,meta);
      if(!choice)throw new Error('Your entry is ready to edit.');
      if(choice==='separate'){
        reviewed=matches.map(({id,revision})=>({id,revision}));
        continue;
      }
      const additions=Object.keys(mergeFields).filter(field=>!choice[field]&&draft[field]);
      const addPhoto=!choice.has_photo&&draft.photo;
      if(!choice.canEdit||(!additions.length&&!addPhoto))return choice;
      const merged={name:choice.name,revision:choice.revision};
      if(addPhoto){merged.photo=draft.photo;merged.frame=draft.frame;}
      for(const field of Object.keys(mergeFields))merged[field]=choice[field]||draft[field];
      return write('students/'+choice.id,'PUT',merged);
    }
  }
}

export function studentEditor(host,meta,student,onSave,{compact=false,name='',photoOnly=false}={}){
  const value=student??{name,campus:null,stage:null,class_year:'',phone:'',email:'',account_id:null,assigned_staff_id:meta.user,revision:0};
  const selectedStaff=meta.staff?.find(person=>person.id===value.assigned_staff_id);
  const original=studentPhotoUrl(student);
  let src=original,frame=JSON.parse(student?.photo_frame||'null');
  const pictureFields=`<section class="student-picture-tools" aria-label="Profile picture">
    <div data-student-picture></div><div class="stack">
    <div class="staff-row"><input type="file" name="photo" accept="image/jpeg,image/png,image/webp" hidden>
      ${button('Choose photo','choose-photo')}${button('Adjust crop','crop','data-crop')}
      ${meta.accountPhoto?button('Use ACS account picture','account-photo','data-account-photo'):''}</div>
    ${student?.has_photo?'<label class="staff-check"><input type="checkbox" name="removePhoto"> Remove profile picture</label>':''}</div></section>`;
  const fields=photoOnly?pictureFields:`
    <label class="field">Name<input name="name" maxlength="100" value="${esc(value.name)}" required></label>
    ${pictureFields}
    <div class="staff-fields"><label class="field">Campus<select name="campus">${choices(meta.options,'campus',value.campus)}</select></label>
    <label class="field">Class year<input name="year" maxlength="60" value="${esc(value.class_year)}"></label>
    ${meta.options.some(option=>option.kind==='stage'&&(!option.retired_at||option.id===value.stage))?
      `<label class="field">Stage<select name="stage">${choices(meta.options,'stage',value.stage)}</select></label>`:''}
    ${meta.coach&&!compact?`<label class="field">Primary contact<select name="assignee">${option('','Unassigned',value.assigned_staff_id)}
      ${!selectedStaff&&value.assigned_staff_id?option(value.assigned_staff_id,'Former team member',value.assigned_staff_id):''}
      ${meta.staff.map(person=>option(person.id,person.name,value.assigned_staff_id)).join('')}</select></label>
      ${additionalStaffField({...meta,user:null},JSON.parse(value.team_json??'[]'),'Additional contact')}`:''}
    ${compact?'':`<label class="field">Phone (optional)<input type="tel" name="phone" maxlength="45" value="${esc(value.phone??'')}"></label>
    <label class="field">Email (optional)<input type="email" name="email" maxlength="254" value="${esc(value.email??'')}"></label>
    <label class="field">ACS member code (optional)<input name="account" maxlength="36" value="${esc(value.account_id??'')}"></label>`}</div>`;
  return formDialog(host,photoOnly?'Student profile picture':student?'Edit student':'Add student',fields,
    async data=>{
      const draft=photoOnly?{
        revision:value.revision,name:value.name,campus:value.campus,stage:value.stage,
        class_year:value.class_year,phone:value.phone,email:value.email,account_id:value.account_id,
      }:{
        revision:value.revision,name:data.get('name'),campus:data.get('campus'),stage:data.get('stage'),
        class_year:data.get('year'),phone:data.get('phone'),email:data.get('email'),account_id:data.get('account'),
        ...(meta.coach&&!compact?{assigned_staff_id:data.get('assignee'),team_members:data.getAll('additionalStaff')}:{}),
      };
      if(data.has('removePhoto'))draft.photo=null;
      else if(src){
        if(src!==original)draft.photo=src;
        if(frame)draft.frame=frame;
      }
      const saved=student?await write('students/'+student.id,'PUT',draft):await addStudent(host,meta,draft);
      if(student&&!photoOnly&&!('photo' in draft)&&!('frame' in draft)){
        const previous={...value,team_members:JSON.parse(value.team_json??'[]')};
        const keys=Object.keys(draft).filter(key=>key!=='revision');
        const pick=row=>Object.fromEntries(keys.map(key=>[key,row[key]]));
        rememberEdit(meta.user,'Edited student · '+student.name,'students/'+student.id,student,saved,pick(previous),pick(draft));
      }
      onSave(saved);
    },{label:photoOnly?'Save picture':student?'Save':'Add student',extra:()=>[src,frame],mount(form,dialog){
      dialog.insertAdjacentHTML('beforeend',photoFrameDialog());
      const openFrame=photoFrameEditor(dialog.querySelector('.photo-frame-dialog'));
      const preview=form.querySelector('[data-student-picture]'),crop=form.querySelector('[data-crop]');
      const account=form.querySelector('[data-account-photo]'),picker=form.elements.photo,remove=form.elements.removePhoto;
      const choose=form.querySelector('[data-act=choose-photo]');
      bindPhotoPreviews(preview,dialog);
      function refresh(){
        const visible=src&&!remove?.checked;
        preview.innerHTML=visible?pictureMarkup(src,frame,true):
          '<span class="student-picture-placeholder" aria-hidden="true">'+esc((form.elements.name?.value||value.name).trim().slice(0,1).toUpperCase()||'•')+'</span>';
        crop.hidden=!src||Boolean(remove?.checked);
        if(account)account.hidden=Boolean(form.elements.account&&form.elements.account.value.trim()!==student.account_id);
      }
      async function edit(source){
        const submit=form.querySelector('[type=submit]');
        if(submit.disabled)return;
        const controls=[submit,crop,picker,choose,...(account?[account]:[])];
        for(const control of controls)control.disabled=true;
        const status=form.querySelector('[role=status]');
        try{
          let candidate=src,initial=frame;
          if(source==='file'){
            candidate=await thumbnailData(picker.files[0],1024);
            initial=null;
          }else if(source==='account'){
            const response=await fetch(`/api/staff/students/${student.id}/account-photo`,{cache:'no-store'});
            if(!response.ok)throw new Error('The linked account picture is unavailable.');
            candidate=await thumbnailData(await response.blob(),1024);
            initial=JSON.parse(meta.accountPhoto.frame||'null');
          }
          if(!dialog.open)return;
          const selected=await openFrame(candidate,initial??undefined);
          if(!selected)return;
          src=candidate;
          frame=selected;
          if(remove)remove.checked=false;
          refresh();
          status.textContent='Picture ready to save.';
        }catch(error){status.textContent=error.message;}
        finally{
          picker.value='';
          for(const control of controls)control.disabled=false;
        }
      }
      refresh();
      choose.onclick=()=>picker.click();
      crop.onclick=()=>edit('current');
      picker.onchange=()=>{if(picker.files.length)void edit('file');};
      if(account)account.onclick=()=>edit('account');
      form.elements.account?.addEventListener('input',refresh);
      remove?.addEventListener('change',refresh);
    }});
}

const attendanceLabels={present:'Present',canceled:'Canceled',rescheduled:'Rescheduled'};
const attendanceIcons={'':'minus',present:'check',canceled:'x',rescheduled:'clock'};
function attendanceLabel(entry){
  if(entry.status==='rescheduled'&&entry.rescheduled_at)return 'Rescheduled to '+entry.rescheduled_at.replace('T',' at ')+' (Atlanta)';
  return attendanceLabels[entry.status]??(entry.visible?'Unmarked':'–');
}

export function studentPicker(host,{students,selected,onChange,addNew,fixed=false,showAttendance=true,compact=false,limit=30}){
  const inline=!fixed&&!showAttendance;
  const queryId='student-query-'+crypto.randomUUID();
  const input=`<input id="${queryId}" type="search" data-student-query placeholder="${compact?'Student name':'Search names'}" autocomplete="off">`;
  const selection='<div class="staff-picked staff-row" aria-label="Selected students"></div>';
  host.innerHTML=`<div class="field" ${fixed?'hidden':''}><label for="${queryId}">${compact?'Student name':'Find students'}</label>
    ${inline?`<div class="staff-student-input">${selection}${input}</div>`:input}</div>
    ${inline?'':selection}<div class="staff-student-matches"></div>
    ${addNew?button('Add new student','add-student','data-new-student'):''}`;
  const query=host.querySelector('input'),picked=host.querySelector('.staff-picked'),matches=host.querySelector('.staff-student-matches');
  const current=new Map(selected.map(student=>[student.id,student]));
  function attendanceFields(student){
    return `<div class="staff-row" role="group" aria-label="Attendance for ${esc(student.name)}">
      ${Object.entries(attendanceIcons).map(([key,glyph])=>iconButton(glyph,attendanceLabels[key]??'Unmarked',
        {attributes:`data-attendance="${key}" aria-pressed="${key===(student.attendance??'')}"`})).join('')}</div>
      <label class="field" ${student.attendance==='rescheduled'?'':'hidden'}>Rescheduled date and time (Atlanta)
      <input type="datetime-local" data-rescheduled data-draft-ignore value="${esc(student.rescheduled_at??'')}" ${student.attendance==='rescheduled'?'required':'disabled'}></label>
    `;
  }
  function render(){
    picked.innerHTML=[...current.values()].map(student=>inline?
      `<button type="button" class="staff-student-chip" data-act="remove-student" data-id="${esc(student.id)}" aria-label="Remove ${esc(student.name)}"><span>${esc(student.name)}</span><span aria-hidden="true">×</span></button>`:
      `<fieldset data-linked-student="${esc(student.id)}">
      <legend>${esc(student.name)}</legend>${showAttendance?attendanceFields(student):''}
      ${fixed?'':button('Remove','remove-student',`data-id="${esc(student.id)}" aria-label="Remove ${esc(student.name)}"`)}</fieldset>`).join('');
    if(inline)query.placeholder=current.size?'':compact?'Student name':'Search names';
    const text=query.value.trim().toLowerCase();
    const results=text?students.filter(student=>!current.has(student.id)&&student.name.toLowerCase().includes(text)).slice(0,8):[];
    const create=host.querySelector('[data-new-student]');
    const noMatch=text&&!students.some(student=>student.name.toLowerCase().includes(text));
    if(create){create.hidden=Boolean(text);create.disabled=current.size>=limit;}
    matches.innerHTML=results.map(student=>button(student.name,'choose-student',`data-id="${student.id}" ${current.size>=limit?'disabled':''}`)).join('')||
      (noMatch&&addNew?button('Create student “'+query.value.trim()+'”','add-student',current.size>=limit?'disabled':''):
        text?'<p class="muted">No matching students available to select.</p>':'');
  }
  const add=student=>{
    if(current.has(student.id)||current.size>=limit)return;
    current.set(student.id,{id:student.id,name:student.name});query.value='';render();onChange([...current.values()]);
    if(inline)query.focus({preventScroll:true});
  };
  function updateAttendance(row,attendance){
    const id=row.dataset.linkedStudent;
    const time=row.querySelector('[data-rescheduled]');
    time.disabled=time.parentElement.hidden=attendance!=='rescheduled';
    time.required=!time.disabled;
    if(time.disabled)time.value='';
    current.set(id,{...current.get(id),attendance,rescheduled_at:time.value||null});
    onChange([...current.values()]);
  }
  picked.addEventListener('click',event=>{
    const button=event.target.closest('[data-attendance]');
    if(!button)return;
    const row=button.closest('[data-linked-student]');
    for(const choice of row.querySelectorAll('[data-attendance]'))choice.setAttribute('aria-pressed',String(choice===button));
    updateAttendance(row,button.dataset.attendance||null);
  });
  picked.addEventListener('input',event=>{
    if(event.target.matches('[data-rescheduled]'))updateAttendance(event.target.closest('[data-linked-student]'),'rescheduled');
  });
  query.addEventListener('input',render);
  query.addEventListener('keydown',event=>{
    if(event.key!=='Enter')return;
    event.preventDefault();matches.querySelector('button:not([disabled])')?.click();
  });
  host.addEventListener('click',event=>{
    const btn=event.target.closest('button[data-act]');
    if(!btn)return;
    if(btn.dataset.act==='add-student')addNew?.(add,query.value.trim());
    if(btn.dataset.act==='choose-student'){
      const student=students.find(student=>student.id===btn.dataset.id);
      if(student)add(student);
    }
    if(btn.dataset.act==='remove-student'){
      current.delete(btn.dataset.id);render();onChange([...current.values()]);
      if(inline){query.focus({preventScroll:true});return;}
      host.tabIndex=-1;
      (picked.querySelector('[data-act=remove-student]')??host).focus({preventScroll:true});
    }
  });
  render();
  return students=>{
    current.clear();
    for(const student of students)current.set(student.id,student);
    render();
  };
}

export function studentNoteDialog(host,student,value,onSaved){
  formDialog(host,value?'Edit note':'Add note',`<p>${esc(student.name)}</p><label class="field">Note<textarea name="note" required maxlength="6000" rows="5">${esc(value?.body??'')}</textarea></label>`,async data=>{
    const path=`students/${student.id}/notes${value?'/'+value.id:''}`;
    const saved=await write(path,value?'PUT':'POST',{body:data.get('note'),revision:value?.revision??0});
    if(value)rememberEdit(value.author_id,'Edited note · '+student.name,path,value,saved,{body:value.body},{body:saved.body});
    await onSaved();
  });
}

function shareAppointment(host,entryId,students){
  const dialog=modal(host,'Share appointment',`<p>Send each student their own link. New invitations expire in seven days.</p>
    ${students.map(s=>`<section class="panel stack" data-recipient="${esc(s.id)}"><h3>${esc(s.name)}</h3>
      <button class="button outline" type="button" data-prepare>Get invitation link</button><div data-links class="stack"></div><p role="status"></p></section>`).join('')}`);
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  for(const section of dialog.querySelectorAll('[data-recipient]')){
    const prepare=section.querySelector('[data-prepare]'),status=section.querySelector('[role=status]');
    prepare.onclick=async()=>{
      prepare.disabled=true;
      try{
        const {path}=await write('students/'+section.dataset.recipient+'/appointment-invite/'+entryId,'POST',{});
        if(!section.isConnected)return;
        const url=new URL('/'+path,location.origin).href;
        section.querySelector('[data-links]').innerHTML=`<label class="field">Invitation link<input readonly value="${esc(url)}"></label>
          <div class="staff-row">${navigator.share?'<button type="button" class="button primary" data-send>Share link</button>':''}
          <a class="button outline" href="mailto:?subject=ATLCS%20appointment&amp;body=${encodeURIComponent('Open your ATLCS appointment: '+url)}">Email link</a>
          <button type="button" class="button outline" data-copy>Copy link</button></div>`;
        prepare.hidden=true;
        const send=section.querySelector('[data-send]');
        if(send)send.onclick=async()=>{try{await navigator.share({title:'ATLCS appointment',url});}catch(error){if(error.name!=='AbortError')status.textContent='Use Email link or Copy link to send this invitation.';}};
        section.querySelector('[data-copy]').onclick=async()=>{
          try{await navigator.clipboard.writeText(url);status.textContent='Invitation link copied.';}
          catch{section.querySelector('input').select();status.textContent='Copy the selected link.';}
        };
      }catch(error){status.textContent=error.message;prepare.disabled=false;}
    };
  }
  showDialog(dialog);
}

function appointmentStartOptions(selected,display,date){
  const local=display.zone!==staffZone;
  return Array.from({length:24},(_,index)=>{
    const hour=(index+4)*60;
    const options=Array.from({length:12},(_,i)=>{
      const minute=hour+5*i;
      return option(minute,display.label(minute,date),selected);
    }).join('');
    const label=display.label(hour,date,true)+(!local&&hour>=1440?' (next day)':'');
    return `<optgroup label="${label}">${options}</optgroup>`;
  }).join('');
}

export function appointmentDialog(host,student,me,onSaved,students=[],{schedule=false,display=timesheetClock()}={}){
  const categories=me.categories.filter(category=>category.is_appointment&&!category.archived_at);
  if(!me.term){notice('Set up an active term before logging appointments.');return;}
  if(!categories.length){notice('In Timesheet settings, enable “Use for student appointments” on an activity category.');return;}
  const now=staffDay(),rounded=Math.floor(now.minute/5)*5,id=crypto.randomUUID();
  const logCompleted=Boolean(student)&&!schedule;
  const start=logCompleted?Math.max(240,rounded-30):Math.min(1650,rounded);
  const defaultCategory=categories.find(c=>c.id===appointmentCategoryId)?.id??shepherdingCategoryId(categories);
  const action=schedule?'Schedule appointment':logCompleted?'Log appointment':'Create appointment';
  let linked=student?[{id:student.id,name:student.name,attendance:logCompleted?'present':null}]:[];
  formDialog(host,action,`<fieldset><legend>Students in this appointment</legend><div data-pick-students></div></fieldset>
    ${additionalStaffField(me)}
    <label class="field">Category<select name="category" required>${categories.map(category=>option(category.id,category.name,defaultCategory)).join('')}</select></label>
    <label class="staff-check"><input type="checkbox" name="share"> Share invitation links after saving</label>
    <label class="field">Timesheet date<input type="date" name="date" required value="${now.date}"></label>
    <div class="staff-fields"><label class="field">Starts (${display.zone===staffZone?'Atlanta':esc(display.zone.replaceAll('_',' '))})<select name="start" required>${appointmentStartOptions(start,display,now.date)}</select></label>
    <label class="field">Duration<select name="duration">${durationOptions(30)}</select></label></div>`,async data=>{
    const date=data.get('date'),week=weekOfDate(me.term,date),start=Number(data.get('start')),end=start+Number(data.get('duration'));
    if(data.get('category')===appointmentCategoryId&&!linked.length)throw new Error('Select at least one student for Appointment.');
    if(data.has('share')&&!linked.length)throw new Error('Select a student to share an invitation.');
    if(week<1||week>me.term.weeks)throw new Error('Choose a date within the active term.');
    if(end>1680)throw new Error('Choose a duration that ends by 4 AM.');
    const row=await read(`weeks/${me.term.id}/${week}`);
    if(!row.entries.some(entry=>entry.id===id)){
      if(row.submitted_at)throw new Error('Unsubmit this week in Timesheet before logging an appointment.');
      const saved=await write('entries/batch','POST',{term_id:me.term.id,week,revision:row.revision,changes:[{
        id,revision:0,date,start_minute:start,end_minute:end,category_id:data.get('category'),status:logCompleted?'done':'planned',
        staffIds:data.getAll('additionalStaff'),studentIds:linked.map(s=>s.id),
        ...(logCompleted?{studentOutcomes:Object.fromEntries(linked.map(s=>[s.id,{attendance:s.attendance??null,rescheduled_at:s.rescheduled_at??null}]))}:{})
      }]});
      rememberSchedule(me.user,me.term.id,action+' · '+date,{kind:'entries',before:row,after:saved});
    }
    await onSaved({week,id});
    if(data.has('share')&&host.isConnected)shareAppointment(host,id,linked);
  },{label:action,extra:()=>linked,confirmDiscard(form){
    if(form.elements.category.value===appointmentCategoryId&&!linked.length)
      return confirmEmptyAppointmentDelete(form.querySelector('[data-pick-students]'));
  },mount(form){
    const {start,duration,category}=form.elements;
    const legend=form.querySelector('fieldset legend');
    function updateStudentLabel(){legend.textContent=category.value===appointmentCategoryId?'Students in this appointment (required)':'Students in this appointment';}
    category.addEventListener('change',updateStudentLabel);
    updateStudentLabel();
    function updateDurations(){
      const max=Math.min(1440,1680-Number(start.value));
      duration.innerHTML=durationOptions(Math.min(Number(duration.value),max),max);
    }
    start.addEventListener('change',updateDurations);
    // The two zones can change clocks on different dates.
    form.elements.date.addEventListener('change',event=>{
      if(event.target.value)start.innerHTML=appointmentStartOptions(Number(start.value),display,event.target.value);
    });
    updateDurations();
    studentPicker(form.querySelector('[data-pick-students]'),{students:student?[student,...students]:students,selected:linked,fixed:Boolean(student),showAttendance:logCompleted,onChange:values=>{linked=values;},
      addNew:student?null:async (add,name)=>{
        try{
          const meta=await read('options');
          if(!form.isConnected)return;
          studentEditor(host,{...meta,user:me.user,coach:false},null,saved=>{
            if(!students.some(item=>item.id===saved.id))students.push({id:saved.id,name:saved.name});
            add(saved);
          },{compact:true,name});
        }catch(error){form.querySelector('[role=status]').textContent=error.message;}
      }});
  }});
}

const sheetColumns=['name','campus','class_year','stage','primary','phone','email','last','next','status','account','requests','created'];
const editorFields={campus:'campus',class_year:'year',stage:'stage',primary:'assignee',phone:'phone',email:'email'};
function nextAppointmentText(student){
  if(!student.next_slot)return '';
  const [date,minute]=JSON.parse(student.next_slot);
  return localDate(addDays(date,Math.floor(minute/1440)))+' at '+clock(minute);
}
function listDetails(student,listing,group){
  let checkIn='';
  if(!student.archived_at){
    const late=student.last?dayDistance(student.last,listing.date)-listing.days:null;
    checkIn=late===null?'No meetings recorded':late>0?`Check-in due ${late} day${late===1?'':'s'} ago`:
      late===0?'Check-in due today':'Last met '+localDate(student.last);
  }
  return [group==='campus'?'':student.campus_name,student.class_year,group==='stage'?'':student.stage_name,
    group==='assigned'?'':student.assigned_name,student.request_count>0?'Primary seat requested':'',checkIn,
    !student.archived_at&&student.next_slot?'Next appointment '+nextAppointmentText(student):''];
}
const directoryGroups={
  campus:['campus','campus_name','No campus'],stage:['stage','stage_name','No stage'],
  assigned:['assigned_staff_id','assigned_name','Unassigned']
};
function directorySections(students,group){
  const groups=new Map(),fields=directoryGroups[group];
  for(const student of students){
    const key=fields?student[fields[0]]:null;
    if(!groups.has(key))groups.set(key,{label:fields?(student[fields[1]]||fields[2]):'',students:[]});
    groups.get(key).students.push(student);
  }
  return [...groups.values()];
}
function sheetValue(student,key){
  switch(key){
    case 'campus':return student.campus_name;
    case 'stage':return student.stage_name;
    case 'primary':return student.assigned_name;
    case 'last':return student.last;
    case 'next':return nextAppointmentText(student);
    case 'status':return student.archived_at?'Archived':'Active';
    case 'account':return student.linked?'Linked':'Unlinked';
    case 'requests':return student.request_count;
    case 'created':return student.created_at?new Date(student.created_at).toISOString().slice(0,10):'';
    default:return student[key];
  }
}

export async function renderStudents(content,dialogs,{item,me,signal,title,active,session}){
  let generation=0,queryTimer;
  const get=path=>api('staff/'+path,{signal});
  const directory='#team/students';
  let sheet=session.studentSheet===true;
  const hiddenColumns=session.studentHiddenColumns??=new Set();
  const alive=()=>active()&&!signal.aborted;
  const errorView=error=>{if(alive())content.innerHTML=title()+empty(error.message,linkButton('Student directory',directory));};
  const swap=status=>{const element=content.querySelector('[data-student-status]');if(element)element.textContent=status;};
  let detail,listing,filters=session.studentFilters??{assigned:'mine',status:'active',page:'1'};
  if(me.intern)filters={...filters,status:'active'};
  const checkInRoute=/^check-ins-(7|14|21|28)$/.exec(item??'');
  if(checkInRoute)filters={assigned:'mine',status:'active',page:'1',due:'1',days:checkInRoute[1]};
  filters={days:String(session.meetDays??14),...filters};
  async function openDetail(canApply){
    const request=canApply?generation:++generation;
    const current=()=>alive()&&request===generation&&(!canApply||canApply());
    try{
      const latest=await get('students/'+item);
      if(!current()||canApply&&!staffDataChanged(detail,latest))return;
      detail=latest;
      const {student,appointments,notes,events,options,staff,user,canEdit,coach}=detail;
      const staffName=staff.find(person=>person.id===student.assigned_staff_id)?.name??(student.assigned_staff_id?'Former team member':'Unassigned');
      const label=type=>options.find(option=>option.id===student[type])?.label;
      const appointmentWeek=appointment=>appointment.visible&&(appointment.term_id===me.term?.id&&(appointment.user_id===user||appointment.participant)?
        `#team/sheet/week/${appointment.week}/${appointment.id}`:`#team/sheet/person/${appointment.participant?user:appointment.user_id}/${appointment.week}/${appointment.term_id}`);
      // Compare all records in the same Atlanta staff day, including its after-midnight hours.
      const sortKey=({date,minute})=>date+' '+String(minute).padStart(4,'0');
      const now=sortKey(staffDay()),history=[],upcoming=[];
      for(const entry of appointments){
        const key=sortKey({date:entry.date,minute:entry.start_minute}),route=appointmentWeek(entry);
        const body=`<strong>${esc(entry.title||'Appointment')}</strong><small>${localDate(entry.date)} · ${timeRange(entry)}</small>
          <span>${esc(entry.staff_name)} · ${esc(attendanceLabel(entry))}</span><div class="staff-row">
          ${route?linkButton('View appointment',route):''}${entry.user_id===user&&!student.archived_at?
            button('Share','student-share-appointment',`data-id="${esc(entry.id)}"`):''}</div>`;
        (key>now?upcoming:history).push({key,body});
      }
      for(const note of notes){
        const actions=(note.author_id===user&&!student.archived_at?
          iconButton('edit','Edit note',{attributes:`data-act="student-edit-note" data-id="${esc(note.id)}"` }):'')+
          (note.canDelete?iconButton('trash','Delete note',{danger:true,attributes:`data-act="student-delete-note" data-id="${esc(note.id)}"`}):'');
        history.push({key:sortKey(staffDay(note.created_at)),body:`<div class="staff-note-header"><strong>Note · ${esc(note.author)}</strong>
          ${actions?`<span class="staff-note-actions">${actions}</span>`:''}</div>
          <small>${when(note.created_at)}${note.edited_at?' · Edited '+when(note.edited_at):''}</small>
          <p class="staff-note">${esc(note.body)}</p>`});
      }
      for(const event of events){
        history.push({key:sortKey(staffDay(event.starts)),body:`<strong>${linkButton(event.title,'#events/'+event.id)}</strong>
          <small>Event attendance · ${when(event.starts)}</small><span>${event.status==='present'?'Present':'Absent'}</span>`});
      }
      const activityList=items=>`<ul class="staff-student-activity">${items.map(({body})=>`<li class="staff-note-card">${body}</li>`).join('')}</ul>`;
      history.sort((a,b)=>b.key.localeCompare(a.key));
      upcoming.sort((a,b)=>a.key.localeCompare(b.key));
      redrawStaff(content,()=>{content.innerHTML=title(student.name)+`<a class="staff-archive-back" href="${directory}">${icon('back')}Student directory</a>
        <section class="staff-section"><div class="staff-row staff-between"><div class="staff-row">${studentPicture(student,true)}<h2>${esc(student.name)}${student.archived_at?' · Archived':''}</h2>
          ${canEdit&&!student.archived_at?button(student.has_photo?'Edit picture':'Add picture','student-picture'):''}</div>
        <div class="staff-row">${canEdit?button('Edit student','student-edit'):''}
          ${(coach||(!student.archived_at&&student.assigned_staff_id===user))?button(student.archived_at?'Restore student':'Archive student','student-archive','',student.archived_at?'outline':'danger'):''}</div></div>
        ${student.archived_at?'':`<div class="staff-row">${button('Add note','student-note','','primary')}
          ${user!==student.assigned_staff_id?button(JSON.parse(student.seat_requests??'[]').includes(user)?'Withdraw request':student.assigned_staff_id?'Request primary seat':'Take primary seat','student-request-seat'):''}
          ${user===student.assigned_staff_id||coach?button('Hand off primary seat','student-handoff'):''}
          ${button('Schedule appointment','student-schedule')}${button('Log appointment','student-appointment')}</div>`}
        <dl class="staff-student-fields">${[
          ['Campus',label('campus')],['Class year',student.class_year],['Stage',label('stage')],['Primary contact',staffName],
          ['Additional contact',staff.filter(person=>JSON.parse(student.team_json??'[]').includes(person.id)).map(person=>person.name).join(', ')],
          ['Primary seat requests',staff.filter(person=>JSON.parse(student.seat_requests??'[]').includes(person.id)).map(person=>person.name).join(', ')],
          ['Phone',student.phone],['Email',student.email],['ACS account',student.account_id?'Linked':'']
        ].filter(([,value])=>value).map(([key,value])=>`<div><dt>${key}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl><p role="status" data-student-status></p></section>
        <section class="staff-section"><h2>Recent activity</h2>${history.length?activityList(history):'<p class="muted">No activity recorded yet.</p>'}</section>
        ${upcoming.length?`<section class="staff-section"><h2>Upcoming appointments</h2>${activityList(upcoming)}</section>`:''}`;});
      if(student.has_photo)bindPhotoPreviews(content.querySelector('[data-view-photo]'),dialogs);
    }catch(error){
      if(current()&&(!canApply||[401,403,404].includes(error.status))){detail=null;errorView(error);}
    }
  }
  const optionsPage=item==='options';
  function optionEditor(value,kind){
    formDialog(dialogs,value?'Edit '+kind:'Add '+kind,`<label class="field">Name<input name="name" required maxlength="80" value="${esc(value?.label??'')}"></label>
      <label class="field">Position<input type="number" name="position" min="0" max="1000000" required value="${value?.position??(Math.max(-10,
        ...listing.options.filter(option=>option.kind===kind).map(option=>option.position))+10)}"></label>
      ${value?`<label class="staff-check"><input type="checkbox" name="retired" ${value.retired_at?'checked':''}> Retired</label>`:''}`,
      async data=>{
        await write('options','PUT',{id:value?.id,revision:value?.revision??0,kind,label:data.get('name'),
          position:Number(data.get('position')),retired:data.has('retired')});
        await openOptions();
      });
  }
  async function openOptions(canApply){
    const request=canApply?generation:++generation;
    const current=()=>alive()&&request===generation&&(!canApply||canApply());
    try{
      const latest=await get('options');
      if(!current()||canApply&&!staffDataChanged(listing,latest))return;
      listing=latest;
      redrawStaff(content,()=>{content.innerHTML=title()+`<a class="staff-archive-back" href="${directory}">${icon('back')}Student directory</a>`+
        ['campus','stage'].map(kind=>`<section class="staff-section"><div class="staff-row staff-between"><h2>${kind==='campus'?'Campuses':'Stages'}</h2>
          ${button('Add '+kind,'student-add-option',`data-kind="${kind}"`,'primary')}</div>${table(['Name','Position','Status',''],
            listing.options.filter(value=>value.kind===kind).map(value=>tr([esc(value.label),value.position,value.retired_at?'Retired':'Active',
              button('Edit','student-edit-option',`data-id="${value.id}" data-kind="${kind}"`)] )).join('')||
              '<tr><td colspan="4">No options added.</td></tr>')}</section>`).join('');});
    }catch(error){
      if(current()&&(!canApply||[401,403].includes(error.status))){listing=null;errorView(error);}
    }
  }
  function renderListControls(){
    content.innerHTML='<div class="staff-directory-controls stack">'+title()+`<h2 class="staff-directory-title">Student directory</h2>
      <div class="staff-directory-heading">
      <fieldset class="staff-directory-status" ${me.intern?'hidden':''}><legend>Student status</legend>
        ${[['active','Active'],['archived','Archived'],['all','All']].map(([value,label])=>
          `<label><input type="radio" name="directory-status" value="${value}" ${filters.status===value?'checked':''}><span>${label}</span></label>`).join('')}
      </fieldset>
      <div class="staff-row">${me.intern?'':linkButton('Sign-ups',directory+'/signups')}${button('Export','student-export')}${button('+ Student','student-add','','primary')}</div></div>
      <div class="staff-student-filters">
        <div class="staff-directory-search">
          <label class="field">Assigned contact<select data-filter="assigned">${option('mine','My students',filters.assigned)}
          ${option('all','All students',filters.assigned)}${option('unassigned','Unassigned',filters.assigned)}
          ${listing.staff.map(person=>option(person.id,person.name,filters.assigned)).join('')}</select></label>
          <label class="field">Search students<input type="search" data-filter="q" placeholder="Name, details or notes"></label>
        </div>
        <button type="button" class="staff-filter-toggle" aria-expanded="false" aria-controls="staff-extra-filters">Show more filters</button>
        <div id="staff-extra-filters" class="staff-extra-filters">
      ${button('Advanced filters','student-rules')}
      ${button('Clear advanced filters','student-clear-rules','hidden')}
      <label class="field">Search in<select data-filter="searchField">${option('','All fields')}${Object.entries(searchFields).map(([key,label])=>option(key,label)).join('')}</select></label>
      <label class="field">Campus<select data-filter="campus">${option('','All campuses')}${listing.options.filter(o=>o.kind==='campus').map(o=>option(o.id,archivedLabel(o))).join('')}</select></label>
      <label class="field">Stage<select data-filter="stage">${option('','All stages')}${listing.options.filter(o=>o.kind==='stage').map(o=>option(o.id,archivedLabel(o))).join('')}</select></label>
      <label class="field">Class year<select data-filter="class_year">${option('','All years')}${listing.years.map(year=>option(year,year)).join('')}</select></label>
          <button type="button" class="button outline" data-act="student-primary" aria-pressed="false">Primary only</button>
          <button type="button" class="button outline" data-act="student-due" aria-pressed="false">Needs check-in</button>
          <label class="field" data-checkin-days>Last met<select data-filter="days">${[7,14,21,28].map(days=>option(days,days+' days',filters.days)).join('')}</select></label>
        </div>
      </div>
      <div class="staff-row">
        <fieldset class="staff-directory-status"><legend>Directory view</legend>
          ${[['list','List'],['sheet','Spreadsheet']].map(([key,label])=>`<label><input type="radio" name="directory-view" value="${key}" ${sheet===(key==='sheet')?'checked':''}><span>${label}</span></label>`).join('')}
        </fieldset>
        <details data-sheet-columns ${sheet?'':'hidden'}><summary>Columns</summary><div class="staff-row">
          ${sheetColumns.slice(1).map(key=>`<label class="staff-check"><input type="checkbox" data-column="${key}" ${hiddenColumns.has(key)?'':'checked'}> ${esc(sortFields[key])}</label>`).join('')}
        </div></details>
      </div>
      <div class="staff-directory-results-heading"><strong role="status" data-student-status></strong>
        <label class="field">Sort by<select data-filter="sort" aria-label="Sort by">${option('','Default order')}${Object.entries(sortFields).map(([key,label])=>option(key,label)).join('')}</select></label>
        <label class="field" data-sort-direction>Order<select data-filter="direction" aria-label="Order">${option('asc','Ascending')}${option('desc','Descending')}</select></label>
        <label class="field">Group by<select data-filter="group"><option value="">None</option>
        <option value="campus">Campus</option><option value="stage">Stage</option><option value="assigned">Primary contact</option></select></label>
      </div></div><div data-student-results></div>
      ${me.coach?linkButton('Campus and stage settings',directory+'/options'):''}`;
  }
  function updateFilterCount(){
    const rules=filters.rules?JSON.parse(filters.rules).groups.reduce((n,g)=>n+g.rules.length,0):0;
    content.querySelector('[data-sort-direction]').hidden=!filters.sort;
    content.querySelector('[data-act="student-rules"]').textContent=rules?'Advanced filters ('+rules+')':'Advanced filters';
    content.querySelector('[data-act="student-clear-rules"]').hidden=!rules;
    const count=rules+['searchField','campus','stage','class_year'].filter(key=>filters[key]).length+Number(filters.due==='1')+Number(filters.primary==='1');
    const toggle=content.querySelector('.staff-filter-toggle');
    const label=toggle.getAttribute('aria-expanded')==='true'?'Hide more filters':'Show more filters';
    toggle.textContent=count?`${label} (${count} applied)`:label;
  }
  let displayedQuery;
  function showList(next,first){
    displayedQuery={...filters,page:String(next.page??filters.page)};
    listing=next;
    if(first){
      renderListControls();
      for(const field of content.querySelectorAll('[data-filter]')){
        const value=filters[field.dataset.filter];
        if(value!==undefined)field.value=value;
      }
    }else{
      const choices={
        assigned:[['mine','My students'],['all','All students'],['unassigned','Unassigned'],...next.staff.map(person=>[person.id,person.name])],
        campus:[['','All campuses'],...next.options.filter(o=>o.kind==='campus').map(o=>[o.id,archivedLabel(o)])],
        stage:[['','All stages'],...next.options.filter(o=>o.kind==='stage').map(o=>[o.id,archivedLabel(o)])],
        class_year:[['','All years'],...next.years.map(year=>[String(year),year])]
      };
      for(const [key,options] of Object.entries(choices)){
        const field=content.querySelector(`[data-filter="${key}"]`),value=filters[key]??field.value;
        if(value&&!options.some(([id])=>id===value))options.push([value,field.selectedOptions[0]?.textContent||value]);
        const markup=options.map(([id,label])=>option(id,label)).join('');
        if(field.innerHTML!==markup){field.innerHTML=markup;field.value=value;}
      }
    }
    updateFilterCount();
    content.querySelector('[data-act="student-primary"]').setAttribute('aria-pressed',String(filters.primary==='1'));
    const due=filters.due==='1';
    content.querySelector('[data-act="student-due"]').setAttribute('aria-pressed',String(due));
    content.querySelector('[data-checkin-days]').hidden=!due;
    const page=next.page??Number(filters.page);
    filters.page=String(page);
    renderRows(next);
  }
  function renderRows(next){
    const page=next.page??Number(filters.page);
    const row=student=>{
      const info=listDetails(student,next,filters.group).filter(Boolean);
      return `<li><a href="${directory}/${student.id}">${studentPicture(student)}<strong>${esc(student.name)}${student.archived_at?' · Archived':''}</strong>
        <small>${info.map(esc).join(' · ')}</small></a></li>`;
    };
    const columns=sheetColumns.filter(key=>!hiddenColumns.has(key));
    function cell(student,key){
      if(key==='name')return `<th scope="row"><a href="${directory}/${esc(student.id)}">${esc(student.name)}</a></th>`;
      const value=sheetValue(student,key)??'';
      const editable=student.canEdit&&!student.archived_at&&editorFields[key]&&(key!=='primary'||me.coach)&&
        (key!=='stage'||student.stage||listing.options.some(o=>o.kind==='stage'&&!o.retired_at));
      if(!editable)return `<td>${esc(value)||'—'}</td>`;
      return `<td><button type="button" class="staff-cell-edit" data-act="student-cell" data-id="${esc(student.id)}" data-key="${key}" aria-label="Edit ${esc(sortFields[key])} for ${esc(student.name)}">${esc(value)||'—'}</button></td>`;
    }
    const sections=directorySections(next.students,filters.group).map(({students,label})=>{
      const first=students[0];
      if(sheet){
        const groupRow=label?`<tr class="staff-sheet-group"><th scope="rowgroup" colspan="${columns.length}">${esc(label)} · ${first.group_count} student${first.group_count===1?'':'s'}</th></tr>`:'';
        return `<tbody>${groupRow}${students.map(student=>'<tr>'+columns.map(key=>cell(student,key)).join('')+'</tr>').join('')}</tbody>`;
      }
      const heading=label?`<h3>${esc(label)} · ${first.group_count} student${first.group_count===1?'':'s'}</h3>`:'';
      return heading+`<ul class="staff-student-list">${students.map(row).join('')}</ul>`;
    });
    let results=sections.join('');
    if(sheet&&sections.length){
      const header=columns.map(key=>{
        const sorted=filters.sort===key,descending=filters.direction==='desc';
        return `<th scope="col" ${sorted?`aria-sort="${descending?'descending':'ascending'}"`:''}>
          <button type="button" data-act="student-sort" data-key="${key}">${esc(sortFields[key])}${sorted?(descending?' ↓':' ↑'):''}</button></th>`;
      }).join('');
      results=`<div tabindex="0" role="region" aria-label="Student spreadsheet" class="staff-sheet-scroll">
        <table class="staff-sheet" aria-label="Students"><thead><tr>${header}</tr></thead>${results}</table></div>`;
    }
    const pageLabel=next.totalPages?`Page ${page} of ${next.totalPages}`:`Page ${page}`;
    const summary=Number.isInteger(next.total)?`${next.total} ${next.total===1?'student':'students'} · ${next.totalPages?pageLabel:'0 pages'}`:pageLabel;
    swap(summary);
    const resultPanel=content.querySelector('[data-student-results]');
    const left=resultPanel.querySelector('.staff-sheet-scroll')?.scrollLeft??0;
    resultPanel.classList.toggle('student-sheet-results',sheet);
    resultPanel.innerHTML=`
      ${results||'<p class="empty">No students match these filters.</p>'}
      ${page>1||next.hasMore?`<div class="staff-row">${button('Previous','student-prev',page<=1?'disabled':'')}
        <span>${pageLabel}</span>${button('Next','student-next',next.hasMore?'':'disabled')}</div>`:''}`;
    const spreadsheet=resultPanel.querySelector('.staff-sheet-scroll');
    if(spreadsheet)spreadsheet.scrollLeft=left;
  }
  async function openList(first=false,canApply){
    const request=canApply?generation:++generation;
    const query=new URLSearchParams(filters).toString();
    const current=()=>alive()&&request===generation&&(!canApply||canApply());
    try{
      const next=await get('students?'+query);
      if(!current()||canApply&&session.studentList?.key===query&&!staffDataChanged(listing,next))return;
      session.studentList={key:new URLSearchParams(filters).toString(),data:next};
      const draw=()=>showList(next,!content.querySelector('[data-student-results]')&&(first||canApply));
      if(canApply)redrawStaff(content,draw);
      else draw();
    }catch(error){
      if(!current()||canApply&&![401,403].includes(error.status))return;
      if([401,403].includes(error.status)||!content.querySelector('[data-student-results]')){listing=null;delete session.studentList;errorView(error);}
      else swap(error.message);
    }
  }
  content.addEventListener('input',event=>{
    if(event.target.dataset.filter!=='q')return;
    clearTimeout(queryTimer);
    filters={...filters,q:event.target.value,page:'1'};
    const requested=++generation;
    queryTimer=setTimeout(()=>{queryTimer=null;if(generation===requested&&alive())void openList();},220);
  },{signal});
  content.addEventListener('change',event=>{
    if(event.target.name==='directory-view'){
      sheet=session.studentSheet=event.target.value==='sheet';
      content.querySelector('[data-sheet-columns]').hidden=!sheet;
      renderRows(listing);return;
    }
    if(event.target.dataset.column){
      const key=event.target.dataset.column;
      if(event.target.checked)hiddenColumns.delete(key);else hiddenColumns.add(key);
      renderRows(listing);return;
    }
    const key=event.target.name==='directory-status'?'status':event.target.dataset.filter;
    if(key&&key!=='q'){filters={...filters,[key]:event.target.value,page:'1'};updateFilterCount();void openList();}
  },{signal});
  content.addEventListener('click',event=>{
    const toggle=event.target.closest('.staff-filter-toggle');
    if(toggle){toggle.setAttribute('aria-expanded',String(toggle.getAttribute('aria-expanded')!=='true'));updateFilterCount();return;}
    const action=event.target.closest('button[data-act]')?.dataset;
    if(!action)return;
    const student=detail?.student;
    switch(action.act){
      case 'student-request-seat': void (async()=>{
        const withdraw=JSON.parse(student.seat_requests??'[]').includes(detail.user);
        try{
          await write('students/'+student.id+'/seat','POST',{action:withdraw?'withdraw':'request',revision:student.revision});
          await openDetail();
        }catch(error){swap(error.message);}
      })();break;
      case 'student-handoff': {
        const requests=JSON.parse(student.seat_requests??'[]');
        const choices=detail.staff.filter(person=>person.id!==student.assigned_staff_id);
        formDialog(dialogs,'Hand off primary seat',`<label class="field">New primary contact<select name="target" required>
          <option value="">Choose a team member</option>${choices.map(person=>option(person.id,person.name+(requests.includes(person.id)?' · Requested seat':''))).join('')}</select></label>
          <p>The outgoing primary stays on the student’s team.</p>`,async data=>{
          await write('students/'+student.id+'/seat','POST',{action:'handoff',target:data.get('target'),revision:student.revision});
          await openDetail();
        },{label:'Hand off primary seat'});
        break;
      }
      case 'student-export': {
        const source=listing,query=displayedQuery,isSheet=sheet;
        const columns=sheetColumns.filter(key=>!hiddenColumns.has(key));
        const listLabels=['Campus','Class year','Stage','Primary contact','Seat request','Check-in','Next appointment'];
        const groupKey=query.group==='assigned'?'primary':query.group;
        const listKeys=['campus','class_year','stage','primary','requests','checkIn','next'];
        const listIndexes=listKeys.map((_,i)=>i).filter(i=>listKeys[i]!==groupKey);
        studentExportDialog(dialogs,{listing:source,query,sheet:isSheet,alive,
          readPage:params=>read('students?'+new URLSearchParams(params)),report:students=>({
            labels:isSheet?columns.map(key=>sortFields[key]):['Student name',...listIndexes.map(i=>listLabels[i])],
            groupColumn:groupKey&&(!isSheet||!columns.includes(groupKey))?sortFields[groupKey]:'',
            groups:directorySections(students,query.group).map(({label,students})=>({label,rows:students.map(s=>{
              if(isSheet)return columns.map(key=>sheetValue(s,key)??'');
              const details=listDetails(s,source,query.group);
              return [s.name+(s.archived_at?' · Archived':''),...listIndexes.map(i=>details[i]??'')];
            })}))
          })});
        break;
      }
      case 'student-sort': {
        const direction=filters.sort===action.key&&filters.direction!=='desc'?'desc':'asc';
        filters={...filters,sort:action.key,direction,page:'1'};
        content.querySelector('[data-filter="sort"]').value=action.key;
        content.querySelector('[data-filter="direction"]').value=direction;
        updateFilterCount();void openList();break;
      }
      case 'student-cell': void (async()=>{
        const trigger=event.target.closest('button');
        if(trigger.disabled)return;
        trigger.disabled=true;
        try{
          const current=await read('students/'+action.id);
          if(!alive()||!trigger.isConnected)return;
          if(!current.canEdit||current.student.archived_at){await openList();return;}
          const dialog=studentEditor(dialogs,current,current.student,()=>{void openList();});
          const field=dialog.querySelector('form').elements.namedItem(editorFields[action.key]);
          field?.focus();
        }catch(error){if(alive())swap(error.message);}
        finally{trigger.disabled=false;}
      })();break;
      case 'student-rules':
        studentFilterDialog(dialogs,filters.rules,listing,rules=>{
          filters={...filters,rules,page:'1'};updateFilterCount();void openList();
        });break;
      case 'student-clear-rules':
        filters={...filters,rules:'',page:'1'};updateFilterCount();void openList();break;
      case 'student-primary':
        filters={...filters,primary:filters.primary==='1'?'0':'1',page:'1'};
        void openList();break;
      case 'student-due':
        filters={...filters,due:filters.due==='1'?'0':'1',page:'1'};
        void openList();break;
      case 'student-add': studentEditor(dialogs,{...listing,coach:me.coach,user:me.user},null,saved=>{setTimeout(()=>{if(alive())location.hash=directory+'/'+saved.id;},0);});break;
      case 'student-picture': studentEditor(dialogs,detail,student,()=>{void openDetail();},{photoOnly:true});break;
      case 'student-edit': studentEditor(dialogs,detail,student,()=>{void openDetail();});break;
      case 'student-archive': void (async()=>{
        const archive=!student.archived_at;
        if(!await confirmAction(`${archive?'Archive':'Restore'} ${student.name}?`,{label:archive?'Archive student':'Restore student',danger:archive}))return;
        try{
          const path='students/'+student.id+'/archive';
          const saved=await write(path,'POST',{revision:student.revision,archived:archive});
          if(me.coach)rememberEdit(me.user,(archive?'Archived':'Restored')+' student · '+student.name,path,student,saved,{archived:!archive},{archived:archive},'POST','students/'+student.id);
          if(me.intern&&archive)location.hash=directory;else await openDetail();
        }
        catch(error){swap(error.message);}
      })();break;
      case 'student-share-appointment': shareAppointment(dialogs,action.id,[student]);break;
      case 'student-schedule':
      case 'student-appointment': appointmentDialog(dialogs,student,me,async({week,id})=>{
        await openDetail();
        const status=content.querySelector('[data-student-status]');
        if(alive()&&status)status.innerHTML=(action.act==='student-schedule'?'Appointment scheduled. ':'Appointment logged on your timesheet. ')+linkButton('View in Timesheet',`#team/sheet/week/${week}/${id}`);
      },[],{schedule:action.act==='student-schedule'});break;
      case 'student-note': studentNoteDialog(dialogs,student,null,openDetail);break;
      case 'student-delete-note': void (async()=>{
        const note=detail.notes.find(item=>item.id===action.id);
        const preview=note.body.length>120?note.body.slice(0,120)+'…':note.body;
        if(!await confirmAction(`Permanently delete this note for ${student.name}?\n\n${preview}`,{label:'Delete note',danger:true})||!alive())return;
        try{
          await write('students/'+student.id+'/notes/'+note.id,'DELETE',{revision:note.revision});
          await openDetail();
        }catch(error){
          if([404,409,423].includes(error.status))await openDetail();
          swap(error.message);
        }
      })();break;
      case 'student-edit-note': studentNoteDialog(dialogs,student,detail.notes.find(note=>note.id===action.id),openDetail);break;
      case 'student-add-option': optionEditor(null,action.kind);break;
      case 'student-edit-option': optionEditor(listing.options.find(value=>value.id===action.id),action.kind);break;
      case 'student-prev': case 'student-next':
        filters.page=String(Number(filters.page)+(action.act==='student-prev'?-1:1));void openList();break;
    }
  },{signal});
  signal.addEventListener('abort',()=>{
    clearTimeout(queryTimer);
    if(!item||checkInRoute)session.studentFilters=filters;
  },{once:true});
  const watch=refresh=>watchStaff(content,{active:alive,signal,ready:()=>!queryTimer},refresh);
  if(optionsPage){
    if(me.coach){await openOptions();watch(openOptions);}
    else errorView(new Error('Player-coach access is required to manage student options.'));
  }
  else if(item==='signups'){
    if(me.intern)errorView(new Error('Staff access is required to see sign-ups.'));
    else await (await import('./staff-signups.js')).renderSignups(content,{title,alive,directory,signal});
  }
  else if(item&&safeId.test(item)){await openDetail();watch(openDetail);}
  else{
    if(!me.intern&&session.studentList?.key===new URLSearchParams(filters).toString())showList(session.studentList.data,true);
    await openList(true);
    watch(canApply=>openList(false,canApply));
  }
}
